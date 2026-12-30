from netbox.plugins import PluginMenuItem

menu_items = (
    PluginMenuItem(link='plugins:netbox_home_map:map', link_text='ネットワークマップ', auth_required=True),
)
