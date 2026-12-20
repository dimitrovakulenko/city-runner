"""Allow the configured daily map download allowance."""

from alembic import op

revision = "0023_city_download_limit"
down_revision = "0022_city_request_limit"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("city_provider_admission_bytes_reserved_check", "city_provider_admission", type_="check")
    op.create_check_constraint("city_provider_admission_bytes_reserved_check", "city_provider_admission",
                               "bytes_reserved >= 0")


def downgrade():
    op.drop_constraint("city_provider_admission_bytes_reserved_check", "city_provider_admission", type_="check")
    op.create_check_constraint("city_provider_admission_bytes_reserved_check", "city_provider_admission",
                               "bytes_reserved BETWEEN 0 AND 268435456")
