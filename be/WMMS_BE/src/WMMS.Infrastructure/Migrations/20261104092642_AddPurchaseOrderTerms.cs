using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace WMMS.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AddPurchaseOrderTerms : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(@"
                IF COL_LENGTH('purchase_orders', 'terms') IS NULL
                BEGIN
                    ALTER TABLE [purchase_orders] ADD [terms] nvarchar(1000) NULL;
                END");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "terms",
                table: "purchase_orders");
        }
    }
}
