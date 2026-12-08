"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  CountEntry,
  InventoryProduct,
  InventorySubmissionPreview,
} from "@/types/inventory";
import { parseCountCommand } from "@/lib/inventory/parser";
import { matchProduct } from "@/lib/inventory/matcher";
import {
  buildInventorySummary,
  getDiscrepancyRows,
} from "@/lib/inventory/session";

import {
  buildSubmissionPreview,
  formatHistoricalEntryDate,
  formatHistoryDate,
  formatDifference,
  formatSubmittedSessionDate,
  getAdjustmentActionText,
  getDifferenceColorClass,
  getDifferenceLabel,
  getHistoryItemTitle,
  getProductCount,
  getProductNameForHistoryItem,
} from "./helpers";
import type { SquareInventoryHistoryItem } from "./helpers";

type CollapsibleSectionProps = {
  title: string;
  description?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
};

type HistoricalInventoryEntry = {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  rawText: string;
  source: "typed" | "voice";
  createdAt: string;
  submittedAt: string | null;
  submissionId: string | null;
};

type HistoricalInventoryEntriesResponse = {
  success?: boolean;
  entries?: HistoricalInventoryEntry[];
  error?: string;
  details?: string;
};

type SpeechRecognitionResultLike = {
  transcript: string;
};

type SpeechRecognitionEventLike = Event & {
  results: {
    [index: number]: {
      [index: number]: SpeechRecognitionResultLike;
    };
  };
};

type SpeechRecognitionErrorEventLike = Event & {
  error: string;
};

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

type SquareInventoryHistoryResponse = {
  success?: boolean;
  count?: number;
  changes?: SquareInventoryHistoryItem[];
  error?: string;
  details?: string;
};

type SubmittedSessionSummary = {
  submittedAt: string;
  submittedCount: number;
  items: InventorySubmissionPreview[];
};

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

const INVENTORY_ENTRIES_STORAGE_KEY = "speakstock_inventory_entries";

function CollapsibleSection({
  title,
  description,
  defaultOpen = false,
  children,
}: CollapsibleSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-5">
      <button
        type="button"
        onClick={() => setIsOpen((current) => !current)}
        className="flex w-full items-start justify-between gap-4 text-left"
      >
        <div>
          <h2 className="text-xl font-semibold">{title}</h2>
          {description && (
            <p className="mt-1 text-sm text-zinc-400">{description}</p>
          )}
        </div>

        <span className="rounded-md border border-zinc-700 px-2 py-1 text-sm text-zinc-300">
          {isOpen ? "Hide" : "Show"}
        </span>
      </button>

      {isOpen && <div className="mt-4">{children}</div>}
    </section>
  );
}

export default function InventoryPage() {
  const [command, setCommand] = useState("");
  // The last text produced by speech recognition. We don't store "source"
  // directly; it's derived below by comparing this to the current input.
  const [voiceTranscript, setVoiceTranscript] = useState<string | null>(null);
  // Derived state: if the input still holds exactly what voice produced, the
  // entry came from voice. Any hand edit makes them differ, so it becomes
  // "typed" with no extra bookkeeping in onChange.
  const commandSource: CountEntry["source"] =
    voiceTranscript !== null && command === voiceTranscript
      ? "voice"
      : "typed";
  const [error, setError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [undoMessage, setUndoMessage] = useState<string | null>(null);
  const [isReviewConfirmed, setIsReviewConfirmed] = useState(false);
  // First tap on "Clear Session" arms it; the second tap actually clears.
  const [isConfirmingClear, setIsConfirmingClear] = useState(false);
  const [submissionPreview, setSubmissionPreview] = useState<
    InventorySubmissionPreview[] | null
  >(null);
  const [isSubmittingToSquare, setIsSubmittingToSquare] = useState(false);
  const [products, setProducts] = useState<InventoryProduct[]>([]);
  const [isLoadingProducts, setIsLoadingProducts] = useState(true);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [entries, setEntries] = useState<CountEntry[]>([]);
  const [hasLoadedEntries, setHasLoadedEntries] = useState(false);
  const [historyItems, setHistoryItems] = useState<
    SquareInventoryHistoryItem[]
  >([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [submittedSessionSummary, setSubmittedSessionSummary] =
    useState<SubmittedSessionSummary | null>(null);
  const [historicalEntries, setHistoricalEntries] = useState<
    HistoricalInventoryEntry[]
  >([]);
  const [isLoadingHistoricalEntries, setIsLoadingHistoricalEntries] =
    useState(false);
  const [historicalEntriesError, setHistoricalEntriesError] = useState<
    string | null
  >(null);
  const summaryRows = useMemo(() => {
    return buildInventorySummary(products, entries);
  }, [products, entries]);
  const discrepancyRows = useMemo(() => {
    return getDiscrepancyRows(summaryRows);
  }, [summaryRows]);
  const countedItemCount = new Set(entries.map((entry) => entry.productId))
    .size;
  const pendingAdjustmentCount = discrepancyRows.length;

  // shortLabel is shown on phones, where four stats sit in one narrow row.
  const sessionStats = [
    {
      label: "Products Loaded",
      shortLabel: "Products",
      value: products.length,
    },
    {
      label: "Entries Added",
      shortLabel: "Entries",
      value: entries.length,
    },
    {
      label: "Items Counted",
      shortLabel: "Counted",
      value: countedItemCount,
    },
    {
      label: "Adjustments Pending",
      shortLabel: "Pending",
      value: pendingAdjustmentCount,
    },
  ];

  async function loadAdminStatus() {
    try {
      const response = await fetch("/api/auth/status");
      const data = (await response.json()) as { isAdmin?: boolean };

      setIsAdmin(data.isAdmin === true);
    } catch {
      setIsAdmin(false);
    }
  }

  async function loadProducts() {
    try {
      setIsLoadingProducts(true);
      setProductsError(null);

      const response = await fetch("/api/square/products");

      if (!response.ok) {
        throw new Error("Failed to load products from Square.");
      }

      const data = (await response.json()) as {
        products?: InventoryProduct[];
      };

      setProducts(data.products ?? []);
    } catch (caughtError) {
      if (caughtError instanceof Error) {
        setProductsError(caughtError.message);
      } else {
        setProductsError("Something went wrong while loading products.");
      }
    } finally {
      setIsLoadingProducts(false);
    }
  }

  async function loadHistoricalEntries() {
    try {
      setHistoricalEntriesError(null);
      setIsLoadingHistoricalEntries(true);

      const response = await fetch("/api/inventory/entries");

      const data =
        (await response.json()) as HistoricalInventoryEntriesResponse;

      if (!response.ok || !data.success) {
        throw new Error(
          data.details ?? data.error ?? "Failed to load historical entries.",
        );
      }

      setHistoricalEntries(data.entries ?? []);
    } catch (caughtError) {
      if (caughtError instanceof Error) {
        setHistoricalEntriesError(caughtError.message);
      } else {
        setHistoricalEntriesError(
          "Something went wrong while loading historical entries.",
        );
      }
    } finally {
      setIsLoadingHistoricalEntries(false);
    }
  }

  async function loadInventoryHistory() {
    try {
      setHistoryError(null);
      setIsLoadingHistory(true);

      const response = await fetch(
        "/api/square/inventory/history?days=1&limit=25",
      );

      const data = (await response.json()) as SquareInventoryHistoryResponse;

      if (!response.ok || !data.success) {
        throw new Error(
          data.details ?? data.error ?? "Failed to load inventory history.",
        );
      }

      setHistoryItems(data.changes ?? []);
    } catch (caughtError) {
      if (caughtError instanceof Error) {
        setHistoryError(caughtError.message);
      } else {
        setHistoryError(
          "Something went wrong while loading inventory history.",
        );
      }
    } finally {
      setIsLoadingHistory(false);
    }
  }

  useEffect(() => {
    if (!hasLoadedEntries) {
      return;
    }

    window.localStorage.setItem(
      INVENTORY_ENTRIES_STORAGE_KEY,
      JSON.stringify(entries),
    );
  }, [entries, hasLoadedEntries]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadAdminStatus();
    void loadHistoricalEntries();
    void loadInventoryHistory();
    void loadProducts();
  }, []);

  useEffect(() => {
    const savedEntries = window.localStorage.getItem(
      INVENTORY_ENTRIES_STORAGE_KEY,
    );

    if (savedEntries) {
      try {
        const parsedEntries = JSON.parse(savedEntries) as CountEntry[];

        // eslint-disable-next-line react-hooks/set-state-in-effect
        setEntries(parsedEntries);
      } catch {
        window.localStorage.removeItem(INVENTORY_ENTRIES_STORAGE_KEY);
      }
    }

    setHasLoadedEntries(true);
  }, []);

  // Entries live only in browser state (and localStorage) until an admin
  // submits. Nothing is written to the database here, so this is synchronous.
  function handleAddEntry() {
    try {
      setError(null);
      setVoiceError(null);
      setSuccessMessage(null);
      setSubmissionPreview(null);
      setIsReviewConfirmed(false);
      setSubmittedSessionSummary(null);

      if (products.length === 0) {
        setError("No products are loaded yet. Check your Square products.");
        return;
      }

      const parsedCommand = parseCountCommand(command);
      const matchedProduct = matchProduct(parsedCommand.productText, products);
      const currentProductCount = getProductCount(
        entries,
        matchedProduct.product.id,
      );

      const updatedProductCount = currentProductCount + parsedCommand.quantity;

      if (updatedProductCount < 0) {
        setError(
          `Cannot subtract ${Math.abs(parsedCommand.quantity)} from ${
            matchedProduct.product.name
          }. The current session count is ${currentProductCount}.`,
        );
        return;
      }

      const newEntry: CountEntry = {
        id: crypto.randomUUID(),
        productId: matchedProduct.product.id,
        productName: matchedProduct.product.name,
        quantity: parsedCommand.quantity,
        rawText: parsedCommand.rawText,
        source: commandSource,
        createdAt: new Date().toISOString(),
      };

      setEntries((currentEntries) => [...currentEntries, newEntry]);

      const isCorrection = parsedCommand.quantity < 0;

      setSuccessMessage(
        `${
          isCorrection
            ? `Subtracted ${Math.abs(parsedCommand.quantity)} from`
            : `Added ${parsedCommand.quantity} to`
        } ${matchedProduct.product.name}. Current session count: ${updatedProductCount}. Matched from "${matchedProduct.matchedAlias}".`,
      );

      setCommand("");
      setVoiceTranscript(null);
    } catch (caughtError) {
      if (caughtError instanceof Error) {
        setError(caughtError.message);
      } else {
        setError("Something went wrong.");
      }
    }
  }

  function handleUndoLastEntry() {
    const lastEntry = entries[entries.length - 1];

    if (!lastEntry) {
      setUndoMessage("No entry to undo.");
      return;
    }

    const remainingEntries = entries.slice(0, -1);

    const remainingProductCount = getProductCount(
      remainingEntries,
      lastEntry.productId,
    );

    if (remainingProductCount < 0) {
      setUndoMessage(
        `Cannot undo this entry because it would leave ${lastEntry.productName} with a negative count.`,
      );
      return;
    }

    setEntries(remainingEntries);
    setSubmissionPreview(null);
    setIsReviewConfirmed(false);

    setUndoMessage(
      `Undid last entry: ${lastEntry.productName} ${lastEntry.quantity}`,
    );

    window.setTimeout(() => {
      setUndoMessage(null);
    }, 4000);
  }

  function handleDeleteEntry(entryId: string) {
    const entryToDelete = entries.find((entry) => entry.id === entryId);

    if (!entryToDelete) {
      return;
    }

    const remainingEntries = entries.filter((entry) => entry.id !== entryId);

    const remainingProductCount = getProductCount(
      remainingEntries,
      entryToDelete.productId,
    );

    if (remainingProductCount < 0) {
      setError(
        `Cannot delete this entry because it would leave ${entryToDelete.productName} with a negative count.`,
      );
      return;
    }

    setEntries(remainingEntries);
    setSubmissionPreview(null);
    setIsReviewConfirmed(false);
    setError(null);
  }

  function handleResetProduct(productId: string) {
    setEntries((currentEntries) =>
      currentEntries.filter((entry) => entry.productId !== productId),
    );
    setSubmissionPreview(null);
    setIsReviewConfirmed(false);
  }

  function handleClearSession() {
    setIsConfirmingClear(false);
    setEntries([]);
    setError(null);
    setVoiceError(null);
    setSuccessMessage(null);
    setSubmissionPreview(null);
    setIsReviewConfirmed(false);
    window.localStorage.removeItem(INVENTORY_ENTRIES_STORAGE_KEY);
  }

  function handlePreviewSubmission() {
    setError(null);
    setVoiceError(null);
    setSuccessMessage(null);

    if (discrepancyRows.length === 0) {
      setError("There are no inventory differences to submit.");
      return;
    }

    if (!isReviewConfirmed) {
      setError(
        "Please confirm that you reviewed the corrections before continuing.",
      );
      return;
    }

    setSubmissionPreview(buildSubmissionPreview(discrepancyRows));
    setSuccessMessage(
      `Prepared ${discrepancyRows.length} correction${
        discrepancyRows.length === 1 ? "" : "s"
      } for adjustment.`,
    );
  }

  async function handleSubmitToSquare() {
    setError(null);
    setVoiceError(null);
    setSuccessMessage(null);

    if (discrepancyRows.length === 0) {
      setError("There are no inventory differences to submit.");
      return;
    }

    if (!isReviewConfirmed) {
      setError(
        "Please confirm that you reviewed the corrections before submitting.",
      );
      return;
    }

    if (!isAdmin) {
      window.location.href = "/login?next=/inventory";
      return;
    }

    const preview = buildSubmissionPreview(discrepancyRows);

    try {
      setIsSubmittingToSquare(true);

      const response = await fetch("/api/square/inventory/submit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          items: preview.map((item) => ({
            productId: item.productId,
            productName: item.productName,
            squareCount: item.squareCount,
            physicalCount: item.physicalCount,
            difference: item.difference,
          })),
          // The session's count entries are saved to the database by the
          // server only after Square accepts the adjustments.
          entries,
        }),
      });

      const data = (await response.json()) as {
        success?: boolean;
        submittedCount?: number;
        error?: string;
        details?: string;
      };

      if (!response.ok || !data.success) {
        throw new Error(
          data.details ?? data.error ?? "Square submission failed.",
        );
      }

      const submittedCount = data.submittedCount ?? preview.length;

      setSubmissionPreview(preview);

      setSubmittedSessionSummary({
        submittedAt: new Date().toISOString(),
        submittedCount,
        items: preview,
      });

      setSuccessMessage(
        `Submitted ${submittedCount} adjustment${
          submittedCount === 1 ? "" : "s"
        } to Square.`,
      );

      setEntries([]);
      setIsReviewConfirmed(false);
      window.localStorage.removeItem(INVENTORY_ENTRIES_STORAGE_KEY);

      await loadProducts();
      await loadInventoryHistory();
      await loadHistoricalEntries();
    } catch (caughtError) {
      if (caughtError instanceof Error) {
        setError(caughtError.message);
      } else {
        setError("Something went wrong while submitting to Square.");
      }
    } finally {
      setIsSubmittingToSquare(false);
    }
  }

  function handleStartVoiceInput() {
    setError(null);
    setVoiceError(null);

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setVoiceError(
        "Voice input is not supported in this browser. Try Chrome or Edge, or use typed input.",
      );
      return;
    }

    const recognition = new SpeechRecognition();

    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.continuous = false;

    recognition.onstart = () => {
      setIsListening(true);
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognition.onerror = (event) => {
      setIsListening(false);
      setVoiceError(`Voice input error: ${event.error}`);
    };

    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;

      if (!transcript) {
        setVoiceError(
          "Could not understand the voice input. Please try again.",
        );
        return;
      }

      const trimmedTranscript = transcript.trim();

      setCommand(trimmedTranscript);
      setVoiceTranscript(trimmedTranscript);
    };

    recognition.start();
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", {
      method: "POST",
    });

    setIsAdmin(false);
  }

  return (
    <main className="min-h-screen bg-zinc-950 px-3 py-4 text-zinc-100 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-6xl space-y-4 sm:space-y-8">
        <section>
          {/* Title and login stay on one row at every width. */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-400 sm:text-sm">
                SpeakStock
              </p>
              <h1 className="mt-1 text-xl font-bold sm:mt-2 sm:text-3xl">
                Inventory Reconciliation
              </h1>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              {/* On phones the status line below already says which mode. */}
              <span
                className={`hidden rounded-full border px-3 py-1 text-xs font-semibold sm:inline-block ${
                  isAdmin
                    ? "border-emerald-800 bg-emerald-950 text-emerald-300"
                    : "border-zinc-700 bg-zinc-900 text-zinc-400"
                }`}
              >
                {isAdmin ? "Admin Mode" : "Public View"}
              </span>

              {isAdmin ? (
                <button
                  onClick={handleLogout}
                  className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:bg-zinc-800"
                >
                  Log out
                </button>
              ) : (
                <a
                  href="/login?next=/inventory"
                  className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:bg-zinc-800"
                >
                  Log in
                </a>
              )}
            </div>
          </div>
          <p className="mt-2 hidden max-w-2xl text-zinc-400 sm:block">
            Voice-assisted inventory counting with Square-backed product
            matching and adjustment review. Type a count like{" "}
            <span className="font-semibold text-zinc-200">Miller Lite 48</span>.
          </p>

          {/* One status line replaces the separate mode and product banners. */}
          <p
            className={`mt-3 rounded-lg border px-3 py-2 text-sm sm:mt-4 sm:px-4 sm:py-3 ${
              isAdmin
                ? "border-emerald-900 bg-emerald-950 text-emerald-200"
                : "border-zinc-800 bg-zinc-900 text-zinc-300"
            }`}
          >
            {isAdmin
              ? "Admin mode: Square adjustments are enabled."
              : "Public view: count and review freely. Submitting to Square requires admin login."}{" "}
            <span className="text-zinc-500">
              ·{" "}
              {isLoadingProducts
                ? "Loading products from Square..."
                : `${products.length} product${products.length === 1 ? "" : "s"} loaded`}
            </span>
          </p>

          {productsError && (
            <p className="mt-3 rounded-lg border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-200 sm:px-4 sm:py-3">
              {productsError}
            </p>
          )}

          {/* Four compact stats in one row on phones, cards on larger screens. */}
          <div className="mt-3 grid grid-cols-4 gap-2 sm:mt-4 sm:gap-3">
            {sessionStats.map((stat) => (
              <div
                key={stat.label}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-2 text-center sm:rounded-xl sm:px-4 sm:py-3 sm:text-left"
              >
                <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 sm:text-xs">
                  <span className="sm:hidden">{stat.shortLabel}</span>
                  <span className="hidden sm:inline">{stat.label}</span>
                </p>
                <p className="mt-1 text-xl font-bold text-zinc-100 sm:mt-2 sm:text-2xl">
                  {stat.value}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="sticky top-0 z-10 rounded-xl border border-zinc-800 bg-zinc-900/95 p-3 backdrop-blur sm:p-5">
          <div className="flex items-center gap-2">
            <label
              htmlFor="inventory-command"
              className="block text-sm font-medium text-zinc-300"
            >
              Count entry
            </label>

            {commandSource === "voice" && (
              <span className="rounded-full border border-emerald-800 bg-emerald-950 px-2 py-0.5 text-xs font-semibold text-emerald-300">
                From voice
              </span>
            )}
          </div>

          {/* Phones: input on its own row, three buttons in a row below.
              sm and up: everything on one row. */}
          <div className="mt-2 flex flex-col gap-2 sm:mt-3 sm:flex-row sm:gap-3">
            <input
              id="inventory-command"
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  handleAddEntry();
                }
              }}
              placeholder="Miller Lite 48"
              // Phone keyboards' autocorrect tends to "fix" product names.
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              className="min-h-12 rounded-lg border border-zinc-700 bg-zinc-950 px-4 py-3 text-base text-zinc-100 outline-none focus:border-emerald-500 sm:flex-1"
            />

            <div className="grid grid-cols-[1fr_1.4fr_1fr] gap-2 sm:flex sm:gap-3">
              <button
                onClick={handleStartVoiceInput}
                disabled={isListening}
                className="min-h-11 rounded-lg border border-emerald-700 px-3 py-2 text-sm font-semibold text-emerald-300 hover:bg-emerald-950 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-12 sm:px-5 sm:text-base"
              >
                {isListening ? (
                  "Listening..."
                ) : (
                  <>
                    <span className="sm:hidden">Voice</span>
                    <span className="hidden sm:inline">Use Voice</span>
                  </>
                )}
              </button>

              <button
                onClick={handleAddEntry}
                disabled={isLoadingProducts || products.length === 0}
                className="min-h-11 rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400 sm:min-h-12 sm:px-5 sm:text-base"
              >
                Add Count
              </button>

              <button
                onClick={handleUndoLastEntry}
                disabled={entries.length === 0}
                className="min-h-11 rounded-lg border border-zinc-700 px-3 py-2 text-sm font-semibold text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-12 sm:px-5 sm:text-base"
              >
                <span className="sm:hidden">Undo</span>
                <span className="hidden sm:inline">Undo Last</span>
              </button>
            </div>
          </div>

          {error && (
            <p className="mt-2 rounded-lg border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-200 sm:mt-3 sm:px-4 sm:py-3">
              {error}
            </p>
          )}

          {voiceError && (
            <p className="mt-2 rounded-lg border border-yellow-900 bg-yellow-950 px-3 py-2 text-sm text-yellow-200 sm:mt-3 sm:px-4 sm:py-3">
              {voiceError}
            </p>
          )}

          {successMessage && (
            <p className="mt-2 rounded-lg border border-emerald-900 bg-emerald-950 px-3 py-2 text-sm text-emerald-200 sm:mt-3 sm:px-4 sm:py-3">
              {successMessage}
            </p>
          )}

          {/* Moved out of the button row, where it squeezed the buttons. */}
          {undoMessage && (
            <p className="mt-2 rounded-lg border border-emerald-900 bg-emerald-950 px-3 py-2 text-sm text-emerald-200 sm:mt-3 sm:px-4 sm:py-3">
              {undoMessage}
            </p>
          )}
        </section>

        <CollapsibleSection
          title="Running Count Summary"
          description="Current local count compared with Square inventory."
          defaultOpen
        >
          <div className="flex flex-wrap items-center gap-2">
            {/* Also checking entries.length means the confirm step can't
                linger if entries are emptied some other way (e.g. Undo). */}
            {isConfirmingClear && entries.length > 0 ? (
              <>
                {/* Cancel goes where "Clear Session" was, so an accidental
                    double-tap lands on Cancel, not on the destructive button. */}
                <button
                  onClick={() => setIsConfirmingClear(false)}
                  className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  onClick={handleClearSession}
                  className="rounded-lg bg-red-500 px-4 py-2 text-sm font-semibold text-white hover:bg-red-400"
                >
                  Clear all {entries.length} entr
                  {entries.length === 1 ? "y" : "ies"}
                </button>
              </>
            ) : (
              <button
                onClick={() => setIsConfirmingClear(true)}
                disabled={entries.length === 0}
                className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Clear Session
              </button>
            )}
          </div>

          {/* Phones: one compact card per counted product. */}
          <div className="mt-4 space-y-2 sm:hidden">
            {summaryRows.map((row) => (
              <article
                key={row.productId}
                className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3"
              >
                <div className="min-w-0">
                  <h3 className="font-semibold text-zinc-100">
                    {row.productName}
                  </h3>
                  <p className="mt-1 text-sm text-zinc-400">
                    Square {row.squareCount} · Counted {row.localCount}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <p
                    className={`text-lg font-bold ${getDifferenceColorClass(row.difference)}`}
                  >
                    {formatDifference(row.difference)}
                  </p>

                  <button
                    onClick={() => handleResetProduct(row.productId)}
                    disabled={row.localCount === 0}
                    aria-label={`Reset count for ${row.productName}`}
                    className="rounded-md border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Reset
                  </button>
                </div>
              </article>
            ))}
          </div>

          <div className="mt-4 hidden overflow-x-auto sm:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-400">
                  <th className="py-3 pr-4">Product</th>
                  <th className="py-3 pr-4 text-right">Square</th>
                  <th className="py-3 pr-4 text-right">Counted</th>
                  <th className="py-3 pr-4 text-right">Difference</th>
                  <th className="py-3 pr-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {summaryRows.map((row) => (
                  <tr key={row.productId} className="border-b border-zinc-800">
                    <td className="py-3 pr-4 font-medium">{row.productName}</td>
                    <td className="py-3 pr-4 text-right">{row.squareCount}</td>
                    <td className="py-3 pr-4 text-right">{row.localCount}</td>
                    <td
                      className={`py-3 pr-4 text-right font-semibold ${
                        row.difference === 0
                          ? "text-zinc-400"
                          : row.difference > 0
                            ? "text-emerald-400"
                            : "text-red-400"
                      }`}
                    >
                      {row.difference > 0
                        ? `+${row.difference}`
                        : row.difference}
                    </td>
                    <td className="py-3 pr-4 text-right">
                      <button
                        onClick={() => handleResetProduct(row.productId)}
                        disabled={row.localCount === 0}
                        className="rounded-md border border-zinc-700 px-3 py-1 text-xs font-semibold text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Reset Count
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CollapsibleSection>

        {submittedSessionSummary && (
          <section className="rounded-xl border border-emerald-900 bg-emerald-950/30 p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="text-sm font-semibold uppercase tracking-wide text-emerald-400">
                  Session Submitted
                </p>
                <h2 className="mt-1 text-xl font-semibold text-zinc-100">
                  {submittedSessionSummary.submittedCount} Square adjustment
                  {submittedSessionSummary.submittedCount === 1 ? "" : "s"}{" "}
                  submitted
                </h2>
                <p className="mt-1 text-sm text-zinc-400">
                  Submitted at{" "}
                  {formatSubmittedSessionDate(
                    submittedSessionSummary.submittedAt,
                  )}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSubmittedSessionSummary(null)}
                className="rounded-lg border border-emerald-800 px-4 py-2 text-sm font-semibold text-emerald-200 hover:bg-emerald-900"
              >
                Dismiss
              </button>
            </div>

            <div className="mt-4 space-y-3">
              {submittedSessionSummary.items.map((item) => (
                <article
                  key={item.productId}
                  className="rounded-lg border border-emerald-900/70 bg-zinc-950 p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h3 className="font-semibold text-zinc-100">
                        {item.productName}
                      </h3>

                      <p
                        className={`mt-1 text-sm font-semibold ${
                          item.difference > 0
                            ? "text-emerald-400"
                            : "text-red-400"
                        }`}
                      >
                        {item.label}
                      </p>

                      <p className="mt-1 text-sm text-zinc-400">
                        Square before: {item.squareCount} · Counted:{" "}
                        {item.physicalCount}
                      </p>
                    </div>

                    <div className="text-left sm:text-right">
                      <p className="text-lg font-bold text-zinc-100">
                        {item.difference > 0
                          ? `+${item.difference}`
                          : item.difference}
                      </p>
                      <p className="mt-1 text-sm text-zinc-400">
                        Adjustment quantity: {Math.abs(item.difference)}
                      </p>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-5">
          <h2 className="text-xl font-semibold">Differences to Review</h2>

          {discrepancyRows.length === 0 ? (
            <p className="mt-4 text-sm text-zinc-400">
              No differences yet. Items with a difference of 0 will not need a
              Square correction.
            </p>
          ) : (
            <>
              {/* Phones: one card per product instead of a 6-column table. */}
              <div className="mt-4 space-y-2 sm:hidden">
                {discrepancyRows.map((row) => (
                  <article
                    key={row.productId}
                    className="flex items-start justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3"
                  >
                    <div className="min-w-0">
                      <h3 className="font-semibold text-zinc-100">
                        {row.productName}
                      </h3>
                      <p className="mt-1 text-sm text-zinc-400">
                        Square {row.squareCount} → Counted {row.localCount}
                      </p>
                    </div>

                    <div className="shrink-0 text-right">
                      <p
                        className={`text-lg font-bold ${getDifferenceColorClass(row.difference)}`}
                      >
                        {formatDifference(row.difference)}
                      </p>
                      <p className="text-xs text-zinc-400">
                        {getDifferenceLabel(row.difference)}
                      </p>
                    </div>
                  </article>
                ))}
              </div>

              <div className="mt-4 hidden overflow-x-auto sm:block">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400">
                      <th className="py-3 pr-4">Product</th>
                      <th className="py-3 pr-4 text-right">Square</th>
                      <th className="py-3 pr-4 text-right">Physical Count</th>
                      <th className="py-3 pr-4 text-right">Difference</th>
                      <th className="py-3 pr-4 text-right">Label</th>
                      <th className="py-3 pr-4 text-right">Square Adjustment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {discrepancyRows.map((row) => (
                      <tr
                        key={row.productId}
                        className="border-b border-zinc-800"
                      >
                        <td className="py-3 pr-4 font-medium">
                          {row.productName}
                        </td>
                        <td className="py-3 pr-4 text-right">
                          {row.squareCount}
                        </td>
                        <td className="py-3 pr-4 text-right">{row.localCount}</td>
                        <td
                          className={`py-3 pr-4 text-right font-semibold ${
                            row.difference > 0
                              ? "text-emerald-400"
                              : "text-red-400"
                          }`}
                        >
                          {row.difference > 0
                            ? `+${row.difference}`
                            : row.difference}
                        </td>

                        <td className="py-3 pr-4 text-right text-zinc-300">
                          {getDifferenceLabel(row.difference)}
                        </td>

                        <td className="py-3 pr-4 text-right text-zinc-300">
                          {getAdjustmentActionText(row.difference)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="mt-5 space-y-4">
            <label className="flex items-start gap-3 rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-300">
              <input
                type="checkbox"
                checked={isReviewConfirmed}
                onChange={(event) => setIsReviewConfirmed(event.target.checked)}
                disabled={discrepancyRows.length === 0}
                className="mt-1 h-4 w-4"
              />
              <span>
                I reviewed these inventory differences and confirm that the
                physical counts are accurate.
              </span>
            </label>

            <div className="flex flex-col gap-3 sm:flex-row">
              <button
                onClick={handlePreviewSubmission}
                disabled={discrepancyRows.length === 0 || !isReviewConfirmed}
                className="w-full rounded-lg bg-emerald-500 px-5 py-3 font-semibold text-zinc-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400 sm:w-auto"
              >
                Preview Square Adjustments
              </button>

              <button
                onClick={handleSubmitToSquare}
                disabled={
                  discrepancyRows.length === 0 ||
                  !isReviewConfirmed ||
                  isSubmittingToSquare
                }
                className="w-full rounded-lg bg-red-500 px-5 py-3 font-semibold text-white hover:bg-red-400 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400 sm:w-auto"
              >
                {isSubmittingToSquare
                  ? "Submitting..."
                  : isAdmin
                    ? "Submit Adjustments to Square"
                    : "Log in to Submit to Square"}
              </button>
            </div>
          </div>
        </section>

        {submissionPreview && (
          <CollapsibleSection
            title="Square Adjustment Preview"
            description="Preview of the adjustments prepared for Square."
          >
            <p className="mt-2 text-sm text-emerald-100/80">
              These are the inventory differences prepared for Square. Positive
              differences will be submitted as Inventory Received, and negative
              differences will be submitted as Loss.
            </p>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-emerald-900 text-emerald-100/70">
                    <th className="py-3 pr-4">Product</th>
                    <th className="py-3 pr-4 text-right">Square Count</th>
                    <th className="py-3 pr-4 text-right">Physical Count</th>
                    <th className="py-3 pr-4 text-right">Difference</th>
                    <th className="py-3 pr-4 text-right">Adjustment Type</th>
                  </tr>
                </thead>
                <tbody>
                  {submissionPreview.map((item) => (
                    <tr
                      key={item.productId}
                      className="border-b border-emerald-900/60"
                    >
                      <td className="py-3 pr-4 font-medium">
                        {item.productName}
                      </td>
                      <td className="py-3 pr-4 text-right">
                        {item.squareCount}
                      </td>
                      <td className="py-3 pr-4 text-right">
                        {item.physicalCount}
                      </td>
                      <td
                        className={`py-3 pr-4 text-right font-semibold ${
                          item.difference > 0
                            ? "text-emerald-300"
                            : "text-red-300"
                        }`}
                      >
                        {item.difference > 0
                          ? `+${item.difference}`
                          : item.difference}
                      </td>
                      <td className="py-3 pr-4 text-right">{item.label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <pre className="mt-4 overflow-x-auto rounded-lg border border-emerald-900 bg-zinc-950 p-4 text-xs text-emerald-100">
              {JSON.stringify(submissionPreview, null, 2)}
            </pre>
          </CollapsibleSection>
        )}

        <CollapsibleSection
          title="Recent Square Inventory Changes"
          description="SpeakStock-submitted inventory received and lost adjustments from Square."
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm text-zinc-400">
                Refresh this list after submitting inventory adjustments.
              </p>
            </div>

            <button
              onClick={loadInventoryHistory}
              disabled={isLoadingHistory}
              className="min-h-11 rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoadingHistory ? "Refreshing..." : "Refresh History"}
            </button>
          </div>

          {historyError && (
            <p className="mt-4 rounded-lg border border-red-900 bg-red-950 px-4 py-3 text-sm text-red-200">
              {historyError}
            </p>
          )}

          {!historyError && historyItems.length === 0 && (
            <p className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-400">
              {isLoadingHistory
                ? "Loading recent inventory changes..."
                : "No recent Square inventory changes found."}
            </p>
          )}

          {historyItems.length > 0 && (
            <div className="mt-4 space-y-3">
              {historyItems.map((item, index) => (
                <article
                  key={
                    item.id ??
                    item.referenceId ??
                    `${item.catalogObjectId}-${index}`
                  }
                  className="rounded-lg border border-zinc-800 bg-zinc-950 p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p
                        className={`text-sm font-semibold ${
                          item.label === "Inventory Received"
                            ? "text-emerald-400"
                            : item.label === "Lost"
                              ? "text-red-400"
                              : "text-zinc-300"
                        }`}
                      >
                        {getHistoryItemTitle(item)}
                      </p>

                      <h3 className="mt-1 font-semibold text-zinc-100">
                        {getProductNameForHistoryItem(item, products)}
                      </h3>

                      <p className="mt-1 text-sm text-zinc-400">
                        {item.type === "ADJUSTMENT"
                          ? `${item.fromState ?? "Unknown"} → ${
                              item.toState ?? "Unknown"
                            }`
                          : item.type}
                      </p>
                    </div>

                    <div className="text-left sm:text-right">
                      <p className="text-lg font-bold text-zinc-100">
                        Qty {item.quantity ?? "?"}
                      </p>
                      <p className="mt-1 text-sm text-zinc-400">
                        {formatHistoryDate(
                          item.calculatedAt ?? item.occurredAt,
                        )}
                      </p>
                    </div>
                  </div>

                  {item.referenceId && (
                    <p className="mt-3 break-all text-xs text-zinc-500">
                      Reference: {item.referenceId}
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          title="Entry Log"
          description="Every typed or voice count added during this session."
        >
          {entries.length === 0 ? (
            <p className="mt-4 text-sm text-zinc-400">
              No count entries added yet.
            </p>
          ) : (
            <>
              {/* Phones: compact rows, newest first, same as the table. */}
              <ul className="mt-4 divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-950 sm:hidden">
                {[...entries].reverse().map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-zinc-100">
                        {entry.productName}{" "}
                        <span className="text-zinc-400">
                          {formatDifference(entry.quantity)}
                        </span>
                      </p>
                      <p className="truncate text-xs text-zinc-500">
                        &ldquo;{entry.rawText}&rdquo; · {entry.source}
                      </p>
                    </div>

                    <button
                      onClick={() => handleDeleteEntry(entry.id)}
                      className="shrink-0 rounded-md border border-red-900 px-3 py-2 text-xs font-semibold text-red-300 hover:bg-red-950"
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>

              <div className="mt-4 hidden overflow-x-auto sm:block">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400">
                      <th className="py-3 pr-4">Product</th>
                      <th className="py-3 pr-4 text-right">Quantity</th>
                      <th className="py-3 pr-4">Raw Input</th>
                      <th className="py-3 pr-4">Source</th>
                      <th className="py-3 pr-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...entries].reverse().map((entry) => (
                      <tr key={entry.id} className="border-b border-zinc-800">
                        <td className="py-3 pr-4 font-medium">
                          {entry.productName}
                        </td>
                        <td className="py-3 pr-4 text-right">{entry.quantity}</td>
                        <td className="py-3 pr-4 text-zinc-400">
                          {entry.rawText}
                        </td>
                        <td className="py-3 pr-4 text-zinc-400">
                          {entry.source}
                        </td>
                        <td className="py-3 pr-4 text-right">
                          <button
                            onClick={() => handleDeleteEntry(entry.id)}
                            className="rounded-md border border-red-900 px-3 py-1 text-xs font-semibold text-red-300 hover:bg-red-950"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          title="Historical Entry Log"
          description="Saved typed and voice entries from the SpeakStock database."
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-zinc-400">
              Shows the most recent 100 entries saved by SpeakStock.
            </p>

            <button
              type="button"
              onClick={loadHistoricalEntries}
              disabled={isLoadingHistoricalEntries}
              className="min-h-11 rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoadingHistoricalEntries ? "Refreshing..." : "Refresh Entries"}
            </button>
          </div>

          {historicalEntriesError && (
            <p className="mt-4 rounded-lg border border-red-900 bg-red-950 px-4 py-3 text-sm text-red-200">
              {historicalEntriesError}
            </p>
          )}

          {!historicalEntriesError && historicalEntries.length === 0 && (
            <p className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-400">
              {isLoadingHistoricalEntries
                ? "Loading saved entries..."
                : "No saved entries found."}
            </p>
          )}

          {historicalEntries.length > 0 && (
            <div className="mt-4 space-y-3">
              {historicalEntries.map((entry) => (
                <article
                  key={entry.id}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 p-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h3 className="font-semibold text-zinc-100">
                        {entry.productName}
                      </h3>

                      <p className="mt-1 text-sm text-zinc-400">
                        Raw input:{" "}
                        <span className="text-zinc-300">{entry.rawText}</span>
                      </p>

                      <p className="mt-1 text-sm text-zinc-500">
                        Source: {entry.source} ·{" "}
                        {formatHistoricalEntryDate(entry.createdAt)}
                      </p>
                    </div>

                    <div className="text-left sm:text-right">
                      <p className="text-lg font-bold text-zinc-100">
                        Qty {entry.quantity}
                      </p>

                      <p
                        className={`mt-1 text-sm ${
                          entry.submittedAt
                            ? "text-emerald-400"
                            : "text-zinc-500"
                        }`}
                      >
                        {entry.submittedAt ? "Submitted" : "Not submitted"}
                      </p>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </CollapsibleSection>

        <CollapsibleSection
          title="Loaded Square Products"
          description="Debug view of products loaded from Square."
        >
          <p className="mt-2 text-sm text-zinc-400">
            Temporary debug view showing product names and aliases used for
            matching.
          </p>

          {products.length === 0 ? (
            <p className="mt-4 text-sm text-zinc-400">
              No Square products loaded.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-400">
                    <th className="py-3 pr-4">Product</th>
                    <th className="py-3 pr-4">Aliases</th>
                    <th className="py-3 pr-4 text-right">Square Count</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <tr key={product.id} className="border-b border-zinc-800">
                      <td className="py-3 pr-4 font-medium">{product.name}</td>
                      <td className="py-3 pr-4 text-zinc-400">
                        {product.aliases.join(", ")}
                      </td>
                      <td className="py-3 pr-4 text-right">
                        {product.squareCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CollapsibleSection>
      </div>
    </main>
  );
}
