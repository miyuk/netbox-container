ARG NETBOX_VERSION=latest
FROM ghcr.io/netbox-community/netbox:${NETBOX_VERSION}

# Install NetBox plugins from requirements file.
# - plugin_constraints.txt pins the extra packages the plugins pull in.
# - Packages that already exist in the NetBox image are frozen as constraints
#   so that a plugin cannot silently up- or downgrade NetBox's own
#   dependencies (e.g. Django); such a conflict fails the build instead.
COPY plugin_requirements.txt plugin_constraints.txt /etc/netbox/
RUN /usr/local/bin/uv pip freeze > /tmp/netbox-base-constraints.txt && \
    /usr/local/bin/uv pip install --no-cache-dir \
    -r /etc/netbox/plugin_requirements.txt \
    -c /etc/netbox/plugin_constraints.txt \
    -c /tmp/netbox-base-constraints.txt && \
    rm -f /tmp/netbox-base-constraints.txt

# Ensure plugin static assets are collected into /opt/netbox/netbox/static
COPY configuration/plugins.py /etc/netbox/config/plugins.build.py
COPY scripts/check_plugins.py /opt/netbox/check_plugins.py
RUN mv /etc/netbox/config/plugins.py /etc/netbox/config/plugins.py.bak && \
    cp /etc/netbox/config/plugins.build.py /etc/netbox/config/plugins.py

# Fail the build (so nothing is pushed) unless every plugin is pinned,
# installed at the pinned version, and accepted by this NetBox version.
# NetBox itself only warns and starts without an incompatible plugin.
RUN DEBUG=true \
    SECRET_KEY=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
    /opt/netbox/venv/bin/python /opt/netbox/check_plugins.py \
    --requirements /etc/netbox/plugin_requirements.txt \
    --plugins-file /etc/netbox/config/plugins.py

RUN DEBUG=true \
    SECRET_KEY=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
    /opt/netbox/venv/bin/python /opt/netbox/netbox/manage.py collectstatic \
    --no-input --verbosity 2
RUN rm -f /etc/netbox/config/plugins.py && \
    mv /etc/netbox/config/plugins.py.bak /etc/netbox/config/plugins.py
