-- Google satellite tiles the portal has relayed per billing month ("YYYY-MM", Pacific time), so it never asks Google for
-- more than the monthly cap. One row a month; each tile adds one before Google is asked, and a tile Google did not
-- return is given back.
CREATE TABLE "satellite_tile_usage" (
    "month" TEXT NOT NULL,
    "tiles" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "satellite_tile_usage_pkey" PRIMARY KEY ("month"),
    CONSTRAINT "satellite_tile_usage_month_check" CHECK ("month" ~ '^[0-9]{4}-[0-9]{2}$'),
    CONSTRAINT "satellite_tile_usage_tiles_check" CHECK ("tiles" >= 0)
);
