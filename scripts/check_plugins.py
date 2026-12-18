#!/usr/bin/env python3
"""Verify at image build time that every bundled plugin really loads in NetBox.

NetBox only *warns* when a plugin's PluginConfig.min_version / max_version
excludes the running NetBox version, then starts without that plugin.  The
image build (collectstatic) therefore succeeds even when a plugin is silently
dropped.  This script turns that situation into a build failure so that an
incompatible image is never pushed.

Checks (in order):

1. plugin_requirements.txt: every entry is pinned with ``==`` and the
   installed distribution has exactly that version.
2. Version range (no Django, no database): for every module in PLUGINS, apply
   the same min_version / max_version comparison that NetBox applies in
   ``PluginConfig.validate()``.
3. Django start-up (no database): run ``django.setup()`` with the build-time
   plugin configuration, confirm that NetBox registered every module in
   PLUGINS, and run Django's system checks (``manage.py check``).

Usage (inside the image, as in the Dockerfile)::

    /opt/netbox/venv/bin/python check_plugins.py \
        --requirements /etc/netbox/plugin_requirements.txt \
        --plugins-file /etc/netbox/config/plugins.py

``--netbox-version`` overrides the NetBox version used for check 2 (for
testing, e.g. ``--netbox-version 4.8.0``).  When it differs from the NetBox
installed in the image, check 3 is skipped because it can only exercise the
installed version.
"""

import argparse
import ast
import importlib
import importlib.metadata
import os
import re
import sys
import warnings

NETBOX_ROOT_DEFAULT = "/opt/netbox/netbox"
REQ_LINE = re.compile(r"^(?P<name>[A-Za-z0-9][A-Za-z0-9._-]*)\s*==\s*(?P<version>[^\s;#]+)\s*$")


def log(msg=""):
    print(msg, flush=True)


def normalize(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def read_requirements(path):
    pins, errors = {}, []
    with open(path, encoding="utf-8") as fh:
        for lineno, raw in enumerate(fh, 1):
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            m = REQ_LINE.match(line)
            if not m:
                errors.append(
                    f"{path}:{lineno}: '{line}' is not pinned. Pin every plugin with '==' "
                    f"(see README: plugin version policy)."
                )
                continue
            pins[m.group("name")] = m.group("version")
    return pins, errors


def read_plugins(path):
    """Read PLUGINS / PLUGINS_CONFIG from plugins.py without executing it."""
    with open(path, encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), filename=path)
    plugins, plugins_config = None, {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            if name == "PLUGINS":
                plugins = ast.literal_eval(node.value)
            elif name == "PLUGINS_CONFIG":
                plugins_config = ast.literal_eval(node.value)
    if plugins is None:
        raise SystemExit(f"ERROR: PLUGINS is not defined as a literal list in {path}")
    return list(plugins), plugins_config


def check_requirements(pins):
    errors = []
    log("== 1. plugin_requirements.txt pins vs installed distributions")
    for name, wanted in pins.items():
        try:
            installed = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            errors.append(f"{name}=={wanted} is listed but not installed")
            log(f"  NG  {name}: not installed (wanted {wanted})")
            continue
        ok = installed == wanted
        log(f"  {'OK' if ok else 'NG'}  {name} {installed}" + ("" if ok else f" (wanted {wanted})"))
        if not ok:
            errors.append(f"{name}: installed {installed}, but plugin_requirements.txt pins {wanted}")
    return errors


def module_distribution(module_name):
    dists = importlib.metadata.packages_distributions().get(module_name, [])
    if not dists:
        return "?", "?"
    dist = dists[0]
    try:
        return dist, importlib.metadata.version(dist)
    except importlib.metadata.PackageNotFoundError:
        return dist, "?"


def check_version_range(plugins, netbox_version):
    """Same comparison as netbox.plugins.PluginConfig.validate()."""
    from packaging import version

    errors = []
    current = version.parse(netbox_version)
    log(f"== 2. PluginConfig min_version / max_version vs NetBox {netbox_version}")
    for module_name in plugins:
        dist, dist_version = module_distribution(module_name)
        label = f"{module_name} ({dist} {dist_version})"
        try:
            module = importlib.import_module(module_name)
            config = module.config
        except Exception as exc:  # noqa: BLE001 - report every failure
            errors.append(f"{label}: cannot import plugin config: {exc!r}")
            log(f"  NG  {label}: import failed: {exc!r}")
            continue
        min_v = getattr(config, "min_version", None)
        max_v = getattr(config, "max_version", None)
        span = f"supports NetBox {min_v or '(no minimum)'} .. {max_v or '(no maximum)'}"
        problem = None
        if min_v is not None and current < version.parse(min_v):
            problem = f"requires NetBox >= {min_v}"
        elif max_v is not None and current > version.parse(max_v):
            problem = f"requires NetBox <= {max_v}"
        if problem:
            errors.append(
                f"{label} {problem}, but this image is NetBox {netbox_version}. "
                f"NetBox would start WITHOUT this plugin. Pin a plugin release that supports "
                f"NetBox {netbox_version} in plugin_requirements.txt, or build a NetBox version "
                f"inside the supported range ({span})."
            )
            log(f"  NG  {label}: {span} -> {problem}")
        else:
            log(f"  OK  {label}: {span}")
    return errors


def check_django(plugins):
    errors = []
    log("== 3. django.setup() and system checks with the build-time plugin configuration")
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "netbox.settings")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        import django

        django.setup()
    for w in caught:
        text = str(w.message)
        if text.startswith("Unable to load plugin"):
            errors.append(f"NetBox warning: {text}")
            log(f"  NG  {text}")

    from django.conf import settings
    from netbox.registry import registry

    installed = list(registry["plugins"]["installed"])
    expected = list(getattr(settings, "PLUGINS", []))
    missing = [p for p in expected if p not in installed]
    if expected != plugins:
        log(f"  note: settings.PLUGINS={expected}")
    log(f"  registered plugins: {', '.join(installed) or '(none)'}")
    if missing:
        errors.append(f"configured but not registered by NetBox: {', '.join(missing)}")
        log(f"  NG  not registered: {', '.join(missing)}")

    from django.core.management import call_command
    from django.core.management.base import SystemCheckError

    try:
        call_command("check")
        log("  OK  manage.py check")
    except SystemCheckError as exc:
        errors.append(f"manage.py check failed: {exc}")
        log(f"  NG  manage.py check failed:\n{exc}")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--requirements", required=True, help="plugin_requirements.txt")
    parser.add_argument("--plugins-file", required=True, help="plugins.py that defines PLUGINS")
    parser.add_argument("--netbox-root", default=NETBOX_ROOT_DEFAULT, help="NetBox project directory")
    parser.add_argument("--netbox-version", help="override the NetBox version for the version-range check")
    parser.add_argument("--skip-django", action="store_true", help="skip django.setup() / manage.py check")
    args = parser.parse_args()

    sys.path.insert(0, args.netbox_root)
    from utilities.release import load_release_data

    installed_netbox = load_release_data().version
    target = args.netbox_version or installed_netbox
    log(f"NetBox installed: {installed_netbox} / checking against: {target}")

    pins, errors = read_requirements(args.requirements)
    plugins, _ = read_plugins(args.plugins_file)
    log(f"PLUGINS: {', '.join(plugins)}")

    errors += check_requirements(pins)
    errors += check_version_range(plugins, target)

    if args.skip_django:
        log("== 3. skipped (--skip-django)")
    elif target != installed_netbox:
        log(f"== 3. skipped (--netbox-version {target} differs from installed {installed_netbox})")
    elif errors:
        log("== 3. skipped (earlier checks failed)")
    else:
        errors += check_django(plugins)

    log()
    if errors:
        log(f"PLUGIN CHECK FAILED for NetBox {target} ({len(errors)} problem(s)); the image must not be pushed:")
        for e in errors:
            log(f"  - {e}")
        return 1
    log(f"PLUGIN CHECK PASSED: all {len(plugins)} plugins load on NetBox {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
