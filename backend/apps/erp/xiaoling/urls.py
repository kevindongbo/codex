from django.urls import path

from . import views


urlpatterns = [
    path("skills/", views.Skills.as_view()),
    path("pilot/", views.PilotReport.as_view()),
    path("skills/<slug:code>/pilot-check/", views.PilotCheck.as_view()),
    path("skills/<slug:code>/", views.Switch.as_view()),
    path("skills/<slug:code>/grants/", views.Grants.as_view()),
    path("skills/<slug:code>/versions/", views.Versions.as_view()),
    path("skills/<slug:code>/versions/try/", views.Versions.as_view(), {"action": "try"}),
    path("skills/<slug:code>/versions/discard/", views.Versions.as_view(), {"action": "discard"}),
    path("skills/<slug:code>/publish/", views.Versions.as_view(), {"action": "publish"}),
    path("skills/<slug:code>/impact/", views.Impact.as_view()),
    path("skills/<slug:code>/recycle/", views.Lifecycle.as_view()),
    path("skills/<slug:code>/restore/", views.Lifecycle.as_view(), {"restore": True}),
    path("skills/<slug:code>/model/", views.ModelSettings.as_view()),
    path("skills/<slug:code>/model/reconcile/", views.Reconcile.as_view()),
    path("skills/<slug:code>/items/", views.Items.as_view()),
    path("skills/<slug:code>/imports/", views.Imports.as_view()),
    path("imports/<uuid:pk>/", views.Batch.as_view()),
    path("imports/<uuid:pk>/<slug:action>/", views.BatchAction.as_view()),
    path("skills/<slug:code>/search/", views.Search.as_view()),
    path("items/<uuid:pk>/", views.Item.as_view()),
    path("items/<uuid:pk>/<slug:action>/", views.Transition.as_view()),
    path("handoffs/", views.Handoffs.as_view()),
    path("handoffs/<uuid:pk>/", views.CancelHandoff.as_view()),
    path("handoffs/<uuid:pk>/confirm/", views.ConfirmHandoff.as_view()),
    path("runs/", views.Runs.as_view()),
    path("runs/preview/", views.Preview.as_view()),
    path("runs/<uuid:pk>/", views.Run.as_view()),
    path("runs/<uuid:pk>/adopt/", views.Adopt.as_view()),
    path("runs/<uuid:pk>/assessment/", views.Assessment.as_view()),
]
