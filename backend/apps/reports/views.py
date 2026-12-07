from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.households.services import require_household_permission
from apps.transactions.views import TenantMixin

from .serializers import ReportFilters, ReportOutput
from .services import financial_report


class ReportSummaryView(TenantMixin, APIView):
    @extend_schema(
        parameters=[ReportFilters],
        responses=ReportOutput,
        description=(
            "Estadísticas en ARS con fechas inclusivas. Los rangos predefinidos incluyen hasta "
            "el final del mes seleccionado. Los movimientos efectivos se limitan a la fecha "
            "local actual. Las cuotas se reconocen por vencimiento y los pagos por fecha efectiva. "
            "El filtro de categorías acota gastos, cuotas y sus pagos. Los ingresos y saldos de "
            "apertura abarcan todo el hogar."
        ),
    )
    def get(self, request):
        require_household_permission(self.membership, "reports.view")
        query = request.query_params
        params = {key: query[key] for key in ("period", "start", "end") if key in query}
        if "category_id" in query:
            params["category_id"] = query.getlist("category_id")
        serializer = ReportFilters(data=params)
        serializer.is_valid(raise_exception=True)
        report = financial_report(
            self.membership.household_id, serializer.validated_data, timezone.localdate()
        )
        return Response(ReportOutput(report).data)
