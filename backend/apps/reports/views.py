from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.households.services import require_household_permission
from apps.transactions.views import FinancialPagination, TenantMixin

from .history import history_querysets, history_results, history_totals
from .serializers import HistoryFilters, HistoryOutput, ReportFilters, ReportOutput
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


class ReportHistoryView(TenantMixin, APIView):
    @extend_schema(
        parameters=[HistoryFilters],
        responses=HistoryOutput,
        description=(
            "Historial por fecha efectiva o vencimiento. El estado de pago se calcula a la fecha "
            "local actual. Los filtros de cuenta o sin asignar devuelven gastos cotidianos, "
            "porque las cuotas no tienen cuenta de origen propia. payment_status selecciona "
            "solo cuotas. Los totales abarcan todos los resultados filtrados."
        ),
    )
    def get(self, request):
        require_household_permission(self.membership, "reports.view")
        query = request.query_params
        allowed = set(HistoryFilters().fields)
        unknown = set(query) - allowed
        if unknown:
            from rest_framework.exceptions import ValidationError

            raise ValidationError(
                {"parameters": f"Parámetros desconocidos: {', '.join(sorted(unknown))}"}
            )
        repeated = [key for key in query if key != "category_id" and len(query.getlist(key)) != 1]
        if repeated:
            from rest_framework.exceptions import ValidationError

            raise ValidationError({"parameters": "Los filtros individuales no pueden repetirse."})
        params = {key: query[key] for key in query if key != "category_id"}
        if "category_id" in query:
            params["category_id"] = query.getlist("category_id")
        serializer = HistoryFilters(data=params)
        serializer.is_valid(raise_exception=True)
        filters = serializer.validated_data
        today = timezone.localdate()
        start, end, expenses, due = history_querysets(self.membership.household_id, filters, today)
        summary = history_totals(expenses, due)
        queryset = history_results(expenses, due, filters["ordering"])
        paginator = FinancialPagination()
        page = paginator.paginate_queryset(queryset, request, view=self)
        return Response(
            HistoryOutput(
                {
                    "period": filters["period"],
                    "start": start,
                    "end": end,
                    "as_of": today,
                    "currency": "ARS",
                    "summary": summary,
                    "count": summary["count"],
                    "next": paginator.get_next_link(),
                    "previous": paginator.get_previous_link(),
                    "results": page,
                }
            ).data
        )
