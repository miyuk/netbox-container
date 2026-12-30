from netbox.plugins import PluginConfig

from .version import __version__


class HomeMapConfig(PluginConfig):
    name = 'netbox_home_map'
    verbose_name = 'ネットワークマップ'
    description = '登録内容から拠点・セグメント別のマップを描きます（読み取り専用）'
    version = __version__
    base_url = 'home-map'
    min_version = '4.7.0'


config = HomeMapConfig
