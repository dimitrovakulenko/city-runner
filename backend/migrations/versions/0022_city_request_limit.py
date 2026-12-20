"""Allow the configured daily map request allowance."""

from alembic import op

revision = "0022_city_request_limit"
down_revision = "0021_local_city_index"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("city_provider_admission_requests_reserved_check", "city_provider_admission", type_="check")
    op.create_check_constraint("city_provider_admission_requests_reserved_check", "city_provider_admission",
                               "requests_reserved >= 0")


def downgrade():
    op.drop_constraint("city_provider_admission_requests_reserved_check", "city_provider_admission", type_="check")
    op.create_check_constraint("city_provider_admission_requests_reserved_check", "city_provider_admission",
                               "requests_reserved BETWEEN 0 AND 100")
