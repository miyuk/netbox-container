from django.contrib.auth.mixins import LoginRequiredMixin
from django.views.generic import TemplateView

from .version import __version__


class MapView(LoginRequiredMixin, TemplateView):
    """The page itself holds no data: the browser reads NetBox's own REST API with the session of the person
    who is looking, so NetBox's object permissions decide what they see."""

    template_name = 'netbox_home_map/map.html'
    extra_context = {'plugin_version': __version__}
