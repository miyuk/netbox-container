# netbox-container

Custom NetBox container image with pre-installed plugins, rebuilt for new NetBox patch releases of the supported minor series.

## Overview

This repository builds a Docker image based on the official [`ghcr.io/netbox-community/netbox`](https://github.com/netbox-community/netbox) image with additional plugins installed at build time.

A GitHub Actions workflow runs weekly to detect new NetBox patch releases of the series in `NETBOX_SERIES` (currently `4.7`) and builds and pushes a matching image to the GitHub Container Registry (GHCR). A newer minor release (e.g. 4.8) is **not** built automatically; see [Upgrading NetBox](#upgrading-netbox).

## Included Plugins

| Package | Module (`PLUGINS`) | Description |
|---------|--------------------|-------------|
| [netboxlabs-netbox-custom-objects](https://pypi.org/project/netboxlabs-netbox-custom-objects/) | `netbox_custom_objects` | Custom object types |
| [netbox-security](https://pypi.org/project/netbox-security/) | `netbox_security` | Security zones, policies, NAT |
| [netbox-topology-views](https://pypi.org/project/netbox-topology-views/) | `netbox_topology_views` | Network topology visualization |
| [netbox-plugin-dns](https://pypi.org/project/netbox-plugin-dns/) | `netbox_dns` | DNS zones and records |
| [netboxlabs-netbox-branching](https://pypi.org/project/netboxlabs-netbox-branching/) | `netbox_branching` | Branching (see below) |
| [netboxlabs-diode-netbox-plugin](https://pypi.org/project/netboxlabs-diode-netbox-plugin/) | `netbox_diode_plugin` | Diode ingestion |
| [netbox-acls](https://pypi.org/project/netbox-acls/) | `netbox_acls` | Access lists |
| [netbox-bgp](https://pypi.org/project/netbox-bgp/) | `netbox_bgp` | BGP peer and session management |
| [netbox-qrcode](https://pypi.org/project/netbox-qrcode/) | `netbox_qrcode` | QR code labels |
| [netbox-secrets](https://pypi.org/project/netbox-secrets/) | `netbox_secrets` | Encrypted secrets (see below) |
| [netbox-home-map](./plugins/netbox-home-map) (built from this repository) | `netbox_home_map` | Read-only network map by site and segment (see below) |

The exact versions are in [`plugin_requirements.txt`](./plugin_requirements.txt); netbox-home-map has its own in [`version.py`](./plugins/netbox-home-map/netbox_home_map/version.py).

## Plugin versions

- Every plugin in `plugin_requirements.txt` is pinned with `==`. The pins are chosen so that each plugin's `PluginConfig.min_version` / `max_version` accepts the NetBox series in `NETBOX_SERIES`. The comment on each line records that range.
- [`plugin_constraints.txt`](./plugin_constraints.txt) pins the extra packages the plugins pull in (dnspython, grpcio, ...), so a rebuild of the same NetBox tag installs the same versions.
- Packages that already ship with the NetBox image are frozen during the build, so a plugin cannot change NetBox's own dependencies (e.g. Django). A conflict fails the build.
- Do not bump a plugin together with unrelated changes. When a plugin version changes, check whether it adds database migrations (`<module>/migrations/`): they run against the production database when the new image starts.

### Build-time plugin check

NetBox only logs a warning and starts **without** a plugin whose `min_version` / `max_version` excludes the running NetBox version. To catch this before an image is published, the Dockerfile runs [`scripts/check_plugins.py`](./scripts/check_plugins.py) after installing the plugins. The build (and therefore the push) fails if:

1. a line in `plugin_requirements.txt` is not pinned with `==`, or the installed version differs from the pin;
2. a module in `PLUGINS` (`configuration/plugins.py`) has a `min_version` / `max_version` that excludes the image's NetBox version (same comparison as NetBox's `PluginConfig.validate()`);
3. after `django.setup()` (no database needed) NetBox did not register every plugin in `PLUGINS`, or `manage.py check` reports an error.

The script can be run against another NetBox version for a dry run, e.g. inside an image:

```bash
docker run --rm -e DEBUG=true -e SECRET_KEY=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  -v "$PWD:/src:ro" --entrypoint /opt/netbox/venv/bin/python ghcr.io/<owner>/netbox-container:v4.7.1 \
  /opt/netbox/check_plugins.py --requirements /src/plugin_requirements.txt \
  --plugins-file /src/configuration/plugins.py --netbox-version 4.8.0
```

## Upgrading NetBox

### Patch release in the same series (e.g. 4.7.1 → 4.7.2)

The weekly run builds the newest patch release of `NETBOX_SERIES` automatically. Before deploying it, read the NetBox release notes (core migrations) and confirm the build log shows `PLUGIN CHECK PASSED`.

### New minor release (e.g. 4.7 → 4.8)

1. For **every** plugin, confirm a release that supports the new version exists: PyPI release, the plugin's README / `COMPATIBILITY.md`, and its `PluginConfig.min_version` / `max_version`. If one plugin is not ready yet, stay on the current series.
2. Update `plugin_requirements.txt` (and `plugin_constraints.txt` if needed) and `NETBOX_SERIES` in [`.github/workflows/build.yml`](./.github/workflows/build.yml) in one pull request. List the plugins whose version changed and which of them add migrations.
3. After merging, run the workflow manually with the new version (e.g. `v4.8.0`). The build fails before pushing if any plugin would not load.
4. Take the digest from the run's job summary and update `image.tag` / `image.digest` of NetBox in `home-k8s` (`apps/netbox/helmchart.yaml`). Back up the NetBox database before syncing.

### netbox-secrets

- 3.1.x supports NetBox 4.6 only; with NetBox 4.7.1 it was installed but not loaded. 3.2.0 supports NetBox 4.7.1 – 4.7.99.
- 3.2.0 adds migrations `0012_ltree_paths` (moves `SecretRole` from MPTT to ltree; the reverse migration does not restore the tree) and `0013_alter_owner_related_name`. Back up the database before the first start with 3.2.0.
- NetBox 4.8 is **not** supported yet. Do not move to 4.8 until a netbox-secrets release supports it.

### netbox-home-map

- Its source is in [`plugins/netbox-home-map`](./plugins/netbox-home-map). The Dockerfile installs it by path, so it does not depend on a package of that name on PyPI. The build-time check covers its NetBox version range and loading (2 and 3); the pin check (1) does not apply to it.
- It has no models, migrations, settings or API tokens: the page reads NetBox's REST API in the browser as the signed-in user.
- The image only contains it. To turn it on, add `netbox_home_map` to `PLUGINS` of the deployment (`plugins` in the Helm values), before `netbox_branching` if that is used.
- `min_version` is 4.7.0 and there is no `max_version`: before moving to a new minor release, run its checks against that version (see its README).

## Usage

### Pull a specific version

```bash
docker pull ghcr.io/<owner>/netbox-container:v4.7.1
```

Each build is tagged `<NetBox version>`, `<NetBox version>-<short commit SHA>` (does not move on later rebuilds) and `latest`. Deploy by digest.

## Special setup for NetBox Branching

The NetBox Branching plugin requires a few extra configuration steps beyond a normal plugin install:

- `netbox_branching` must be listed last in `PLUGINS`
- `DATABASES` must use `DynamicSchemaDict` from `netbox_branching.utilities`
- `DATABASE_ROUTERS` must include `netbox_branching.database.BranchAwareRouter`
- PostgreSQL permission must be granted to create schemas for the NetBox database user

This repository includes the package in `plugin_requirements.txt` and enables the required config in `configuration/plugins.py`. That file is only used during the image build (plugin check and `collectstatic`); at runtime the deployment provides its own plugin configuration.

## Manual Build

Go to **Actions → Build and Push NetBox Container Image with Plugins → Run workflow** and optionally supply a version (e.g., `v4.7.1`). Leave the version field empty to build the newest patch release of `NETBOX_SERIES`.

If you changed only plugins or other repository contents and still want to republish the image for an existing NetBox tag, enable **Force rebuild**. The tag then points to the new image; the previous image stays reachable by its digest and by its `<version>-<sha>` tag.

With the GitHub CLI:

```bash
gh workflow run build.yml -R <owner>/netbox-container -f netbox_version=v4.7.1 -f force_rebuild=true
gh run watch -R <owner>/netbox-container
```

The image digest is written to the run's job summary. It can also be read from the registry:

```bash
docker buildx imagetools inspect ghcr.io/<owner>/netbox-container:v4.7.1 --format '{{json .Manifest.Digest}}'
```

## Automated Updates

The [`build.yml`](./.github/workflows/build.yml) workflow runs every Monday at 00:00 UTC. It:

1. Fetches the NetBox releases from the GitHub API and selects the newest patch release of `NETBOX_SERIES` (a newer minor release only produces a warning)
2. Checks whether an image with that tag already exists in GHCR
3. If not, builds the custom image (including the plugin check) and pushes it with the version tag (e.g., `v4.7.2`), the `<version>-<sha>` tag and `latest`
