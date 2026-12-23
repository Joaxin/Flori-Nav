# nav/admin.py
from django.contrib import admin
from .models import NavSite, NavTool, NavCategory, NavSubcategory, NavTombstone

admin.site.register(NavSite)
admin.site.register(NavTool)
admin.site.register(NavCategory)
admin.site.register(NavSubcategory)
admin.site.register(NavTombstone)
