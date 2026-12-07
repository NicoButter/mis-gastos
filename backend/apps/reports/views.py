from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.households.services import require_household_permission
from apps.transactions.views import FinancialPagination, TenantMixin

from .history import history_querysets, history_results, history_totals
from .projection import projection_report
from .savings import savings_report
from .serializers import (
    HistoryFilters,
    HistoryOutput,
    ProjectionFilters,
    ProjectionOutput,
    ReportFilters,
    ReportOutput,
    SavingsFilters,
    SavingsOutput,
)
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
        filters = history_filter_params(request.query_params)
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


def history_filter_params(query):
    allowed = set(HistoryFilters().fields)
    unknown = set(query) - allowed
    if unknown:
        raise ValidationError(
            {"parameters": f"Parámetros desconocidos: {', '.join(sorted(unknown))}"}
        )
    repeated = [key for key in query if key != "category_id" and len(query.getlist(key)) != 1]
    if repeated:
        raise ValidationError({"parameters": "Los filtros individuales no pueden repetirse."})
    params = {key: query[key] for key in query if key != "category_id"}
    if "category_id" in query:
        params["category_id"] = query.getlist("category_id")
    serializer = HistoryFilters(data=params)
    serializer.is_valid(raise_exception=True)
    return serializer.validated_data


class ReportExportView(TenantMixin, APIView):
    @extend_schema(
        parameters=[
            HistoryFilters,
            OpenApiParameter(
                "file_format",
                str,
                enum=["csv", "xlsx"],
                required=True,
                description="Formato de descarga. Máximo 10.000 registros.",
            ),
        ],
        responses={200: OpenApiTypes.BINARY},
        description="Exporta todos los resultados. page y page_size se validan y se ignoran.",
    )
    def get(self, request):
        from django.http import HttpResponse

        from .export import csv_file, export_rows, xlsx_file

        require_household_permission(self.membership, "reports.view")
        query = request.query_params.copy()
        formats = query.getlist("file_format")
        if len(formats) != 1 or formats[0] not in {"csv", "xlsx"}:
            raise ValidationError({"file_format": "Elegí csv o xlsx."})
        del query["file_format"]
        filters = history_filter_params(query)
        now = timezone.localtime()
        start, end, expenses, due = history_querysets(
            self.membership.household_id, filters, now.date()
        )
        rows = export_rows(expenses, due, filters["ordering"])
        selected_filters = {
            key: value for key, value in filters.items() if key not in {"page", "page_size"}
        }
        if formats[0] == "xlsx":
            content = xlsx_file(
                rows,
                self.membership.household.name,
                selected_filters,
                start,
                end,
                now.replace(tzinfo=None),
            )
            content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        else:
            content = csv_file(rows, now.date())
            content_type = "text/csv; charset=utf-8"
        response = HttpResponse(content, content_type=content_type)
        response["Content-Disposition"] = (
            f'attachment; filename="historial-{start}-{end}.{formats[0]}"'
        )
        response["Cache-Control"] = "private, no-store"
        return response


class ReportSavingsView(TenantMixin, APIView):
    @extend_schema(
        parameters=[SavingsFilters],
        responses=SavingsOutput,
        description=(
            "Ahorro efectivo del hogar, con promedio de meses completos y conteos que incluyen "
            "meses parciales. Los fondos y el disponible son actuales, al corte indicado."
        ),
    )
    def get(self, request):
        require_household_permission(self.membership, "reports.view")
        query = request.query_params
        allowed = set(SavingsFilters().fields)
        if set(query) - allowed or any(len(query.getlist(key)) != 1 for key in query):
            raise ValidationError({"parameters": "Parámetros de ahorro inválidos o repetidos."})
        serializer = SavingsFilters(data=query)
        serializer.is_valid(raise_exception=True)
        return Response(
            SavingsOutput(
                savings_report(
                    self.membership.household_id, serializer.validated_data, timezone.localdate()
                )
            ).data
        )


class ReportProjectionView(TenantMixin, APIView):
    @extend_schema(
        parameters=[ProjectionFilters],
        responses=ProjectionOutput,
        description=(
            "Horizonte desde el mes siguiente. Las cuentas activas usan la última vigencia "
            "aplicable y descuentan la conciliación registrada. Las cuotas usan lo pendiente "
            "al corte actual. Los fondos actuales excluyen ingresos previstos."
        ),
    )
    def get(self, request):
        require_household_permission(self.membership, "reports.view")
        query = request.query_params
        if set(query) - {"horizon"} or any(len(query.getlist(key)) != 1 for key in query):
            raise ValidationError({"parameters": "Parámetros inválidos o repetidos."})
        serializer = ProjectionFilters(data=query)
        serializer.is_valid(raise_exception=True)
        return Response(
            ProjectionOutput(
                projection_report(
                    self.membership.household_id,
                    timezone.localdate(),
                    int(serializer.validated_data["horizon"]),
                )
            ).data
        )
