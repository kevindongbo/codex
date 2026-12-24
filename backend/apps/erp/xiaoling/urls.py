from django.urls import path

from . import views


urlpatterns = [
    path("skills/", views.Skills.as_view()),
    path("skills/<slug:code>/", views.Switch.as_view()),
    path("skills/<slug:code>/grants/", views.Grants.as_view()),
    path("skills/<slug:code>/model/", views.ModelSettings.as_view()),
    path("skills/<slug:code>/model/reconcile/", views.Reconcile.as_view()),
    path("skills/<slug:code>/items/", views.Items.as_view()),
    path("skills/<slug:code>/search/", views.Search.as_view()),
    path("items/<uuid:pk>/", views.Item.as_view()),
    path("items/<uuid:pk>/<slug:action>/", views.Transition.as_view()),
    path("runs/", views.Runs.as_view()),
    path("runs/preview/", views.Preview.as_view()),
    path("runs/<uuid:pk>/", views.Run.as_view()),
    path("runs/<uuid:pk>/adopt/", views.Adopt.as_view()),
]
