from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views, wms_views
from . import account_lifecycle, feishu_team

router = DefaultRouter()
router.register("organizations", views.OrganizationViewSet, basename="organization")
router.register("memberships", views.MembershipViewSet, basename="membership")
router.register("warehouses", views.WarehouseViewSet, basename="warehouse")
router.register("stores", views.OwnStoreViewSet, basename="store")
router.register("store-products", views.StoreProductViewSet, basename="store-product")
router.register("products", views.ProductViewSet, basename="product")
router.register("product-images", views.ProductImageViewSet, basename="product-image")
router.register("media-assets", views.UploadedMediaAssetViewSet, basename="media-asset")
router.register("skus", views.SKUViewSet, basename="sku")
router.register("suppliers", views.SupplierViewSet, basename="supplier")
router.register("purchase-orders", views.PurchaseOrderViewSet, basename="purchase-order")
router.register("receipts", views.ReceiptViewSet, basename="receipt")
router.register("stock-balances", views.StockBalanceViewSet, basename="stock-balance")
router.register("stock-ledger", views.StockLedgerViewSet, basename="stock-ledger")
router.register("stock-transfers", views.StockTransferViewSet, basename="stock-transfer")
router.register(
    "replenishment-policies",
    views.ReplenishmentPolicyViewSet,
    basename="replenishment-policy",
)
router.register("replenishment-settings", views.ReplenishmentSettingsViewSet, basename="replenishment-settings")
router.register("replenishment-recommendations", views.ReplenishmentRecommendationViewSet, basename="replenishment-recommendation")
router.register("orders", views.SalesOrderViewSet, basename="order")
router.register("shipments", views.ShipmentViewSet, basename="shipment")
router.register("returns", views.ReturnOrderViewSet, basename="return")
router.register("competitors", views.CompetitorProductViewSet, basename="competitor")
router.register("profit-calculator/strategies", views.ProfitCalculationStrategyViewSet, basename="profit-calculation-strategy")
router.register("profit-calculator/plans", views.ProfitPlanViewSet, basename="profit-plan")
router.register("creators", views.CreatorProfileViewSet, basename="creator")
router.register("creator-collaborations", views.CreatorCollaborationViewSet, basename="creator-collaboration")
router.register("creator-samples", views.CreatorSampleViewSet, basename="creator-sample")
router.register("creator-contents", views.CreatorContentViewSet, basename="creator-content")
router.register("creator-followups", views.CreatorFollowUpViewSet, basename="creator-followup")
router.register("creator-attributions", views.CreatorAttributionViewSet, basename="creator-attribution")
router.register("competitor-snapshots", views.CompetitorSnapshotViewSet, basename="competitor-snapshot")
router.register("audit-logs", views.AuditLogViewSet, basename="audit-log")
router.register("local-imports", views.LocalImportViewSet, basename="local-import")
router.register("tiktok-shop-connections", views.TikTokShopConnectionViewSet, basename="tiktok-shop-connection")
router.register("ai-providers", views.AIProviderConfigViewSet, basename="ai-provider")
router.register("ai-invocations", views.AIInvocationLogViewSet, basename="ai-invocation")
router.register("ai-recommendations", views.AIRecommendationViewSet, basename="ai-recommendation")

urlpatterns = [
    path("feishu-team/status/", feishu_team.StatusView.as_view()),
    path("feishu-team/tasks/", feishu_team.TaskView.as_view()),
    path("feishu-team/tasks/person/", feishu_team.TaskView.as_view(person_detail=True)),
    path("feishu-team/attendance/", feishu_team.AttendanceView.as_view()),
    path("feishu-team/attendance/publish-preview/", feishu_team.PublishView.as_view(preview=True)),
    path("feishu-team/attendance/publish/", feishu_team.PublishView.as_view()),
    path("wms-inventory/connection/", wms_views.ConnectionView.as_view()),
    path("wms-inventory/warehouses/", wms_views.WarehouseView.as_view()),
    path("wms-inventory/bindings/", wms_views.BindingsView.as_view()),
    path("wms-inventory/bindings/<uuid:binding_id>/snapshot/", wms_views.SnapshotView.as_view()),
    path("wms-inventory/warehouse/<uuid:warehouse_id>/overview/", wms_views.WarehouseInventoryOverviewView.as_view()),
    path("wms-inventory/bindings/<uuid:binding_id>/orders/", wms_views.OrderSnapshotView.as_view()),
    path("profit-calculator/v2/", include("apps.erp.market_urls")),
    path("scheduling/", include("apps.erp.scheduling_urls")),
    path("health/", views.health, name="health"),
    path("profit-calculator/config/", views.profit_calculator_config, name="profit-calculator-config"),
    path("profit-calculator/working-config/", views.profit_calculator_working_config, name="profit-calculator-working-config"),
    path("profit-calculator/exchange-rates/", views.profit_exchange_rates, name="profit-exchange-rates"),
    path("profit-calculator/calculate/", views.profit_calculator_calculate, name="profit-calculator-calculate"),
    path("sync/version/", views.sync_version, name="sync-version"),
    path("auth/me/", views.me, name="me"),
    path("integrations/tiktok-shop/callback/", views.tiktok_shop_oauth_callback, name="tiktok-shop-oauth-callback"),
    path("media-assets/<uuid:pk>/content/", views.media_asset_content, name="media-asset-content"),
    path("alphashop-config/", views.AlphaShopConfigurationView.as_view(), name="alphashop-config"),
    path("alphashop-config/test/", views.AlphaShopConfigurationTestView.as_view(), name="alphashop-config-test"),
    path("product-selection/status/", views.ProductSelectionStatusView.as_view(), name="product-selection-status"),
    path("product-selection/keywords/", views.ProductSelectionKeywordView.as_view(), name="product-selection-keywords"),
    path("product-selection/report/", views.ProductSelectionReportView.as_view(), name="product-selection-report"),
    path("internal-accounts/", views.internal_accounts, name="internal-accounts"),
    path("internal-accounts/<uuid:membership_id>/", account_lifecycle.detail, name="internal-account-detail"),
    path("internal-accounts/<uuid:membership_id>/departure-preview/", account_lifecycle.departure_preview),
    path("internal-accounts/<uuid:membership_id>/archive/", account_lifecycle.archive),
    path("internal-accounts/<uuid:membership_id>/restore/", account_lifecycle.restore),
    path("purchase-members/", views.purchase_members, name="purchase-members"),
    path(
        "replenishment/recommendations/",
        views.replenishment_recommendations,
        name="replenishment-recommendations",
    ),
    path("replenishment/batch-policy/", views.replenishment_batch_policy, name="replenishment-batch-policy"),
    path("replenishment/recompute/", views.replenishment_recompute, name="replenishment-recompute"),
    path("replenishment/demand-detail/", views.ReplenishmentDemandDetailView.as_view(), name="replenishment-demand-detail"),
    path("analytics/overview/", views.AnalyticsOverviewView.as_view(), name="analytics-overview"),
    path("analytics/stores/", views.AnalyticsStoresView.as_view(), name="analytics-stores"),
    path("analytics/skus/", views.AnalyticsSkusView.as_view(), name="analytics-skus"),
    path("", include(router.urls)),
]
