import type {
  CountEntry,
  InventoryProduct,
  InventorySubmissionPreview,
  InventorySummaryRow,
} from "@/types/inventory";

export type SquareInventoryHistoryItem = {
  id?: string;
  type: "ADJUSTMENT" | "UNKNOWN";
  catalogObjectId?: string;
  locationId?: string;
  quantity?: string;
  fromState?: string;
  toState?: string;
  occurredAt?: string;
  calculatedAt?: string;
  referenceId?: string;
  source?: string;
  label: "Lost" | "Inventory Received" | "Other";
};

export function getProductCount(
  entries: CountEntry[],
  productId: string,
): number {
  return entries
    .filter((entry) => entry.productId === productId)
    .reduce((total, entry) => total + entry.quantity, 0);
}

export function buildSubmissionPreview(
  discrepancyRows: InventorySummaryRow[],
): InventorySubmissionPreview[] {
  return discrepancyRows.map((row) => ({
    productId: row.productId,
    productName: row.productName,
    squareCount: row.squareCount,
    physicalCount: row.localCount,
    difference: row.difference,
    label: getSubmissionLabel(row.difference),
  }));
}

export function getSubmissionLabel(
  difference: number,
): "Lost" | "Inventory Received" {
  return difference < 0 ? "Lost" : "Inventory Received";
}

export function getDifferenceLabel(difference: number): string {
  if (difference < 0) return "Lost";
  if (difference > 0) return "Inventory Received";
  return "No correction";
}

/** "+5", "-3" or "0": differences always show their sign. */
export function formatDifference(difference: number): string {
  return difference > 0 ? `+${difference}` : `${difference}`;
}

/** Tailwind text color for a difference: green up, red down, gray none. */
export function getDifferenceColorClass(difference: number): string {
  if (difference > 0) return "text-emerald-400";
  if (difference < 0) return "text-red-400";
  return "text-zinc-400";
}

export function getAdjustmentActionText(difference: number): string {
  if (difference < 0) {
    return `Apply ${difference} as Lost`;
  }

  if (difference > 0) {
    return `Apply +${difference} as Inventory Received`;
  }

  return "No correction";
}

export function formatHistoryDate(value?: string): string {
  if (!value) {
    return "Unknown time";
  }

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

export function formatHistoricalEntryDate(value: string): string {
  return formatHistoryDate(value);
}

export function formatSubmittedSessionDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function getHistoryItemTitle(item: SquareInventoryHistoryItem): string {
  if (item.label === "Inventory Received") {
    return "Inventory Received";
  }

  if (item.label === "Lost") {
    return "Lost";
  }

  if (
    item.type === "ADJUSTMENT" &&
    item.fromState === "IN_STOCK" &&
    item.toState === "WASTE"
  ) {
    return "Lost";
  }

  return "Inventory Change";
}

export function getProductNameForHistoryItem(
  item: SquareInventoryHistoryItem,
  products: InventoryProduct[],
): string {
  const product = products.find(
    (candidate) => candidate.id === item.catalogObjectId,
  );

  return product?.name ?? item.catalogObjectId ?? "Unknown product";
}
