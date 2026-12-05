"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { useStoreKey } from "@/lib/queries/keys";

/**
 * CRM › NPS.
 *
 * Three facts kept apart on purpose, because the client's register keeps them
 * apart: we sent something, the customer replied on WhatsApp, the customer
 * filled the form. A reply is not a submission.
 */

export type NpsStage =
  | "pending_initial"
  | "initial_sent"
  | "awaiting_response"
  | "reminder_due"
  | "reminder_sent"
  | "completed"
  | "failed";

export interface NpsUpdateRow {
  checkInId: string;
  partyId: string | null;
  customerName: string | null;
  phone: string | null;
  store: string | null;
  visitAt: string | null;
  visitDate: string | null;
  salesperson: string | null;
  manager: string | null;
  stage: NpsStage;
  stageLabel: string;
  replyState: "none" | "replied" | "submitted";
  initialSentAt: string | null;
  reminderDueAt: string | null;
  reminderSentAt: string | null;
  repliedAt: string | null;
  submittedAt: string | null;
  score: number | null;
  scoreAnswer: string | null;
  failureNote: string | null;
  attempts: number;
  followups: { id: string; at: string; date: string | null; response: string | null }[];
}

export interface NpsResponseRow {
  id: string;
  submittedAt: string;
  rawName: string | null;
  rawNumber: string | null;
  phoneE164: string | null;
  firstPurchase: string | null;
  recommendAnswer: string | null;
  visitPurpose: string | null;
  likedMost: string | null;
  couldImprove: string | null;
  notFound: string | null;
  heardAboutUs: string | null;
  followsSocial: string | null;
  concerns: string | null;
  score: number | null;
  matchState: "matched" | "unmatched" | "ambiguous";
  matchNote: string | null;
  party: { id: string; name: string } | null;
  checkIn: { id: string; timeIn: string; store: { name: string } | null } | null;
}

/** What one uploaded tab did. The three match counts are the honest part. */
export interface NpsSheetImportSummary {
  sheet: string;
  received: number;
  created: number;
  updated: number;
  matched: number;
  ambiguous: number;
  unmatched: number;
  skipped: { row: number; reason: string }[];
  ignoredColumns: string[];
}

export interface NpsImportResult {
  file: string | null;
  sheetNames: string[];
  responses: NpsSheetImportSummary | null;
  followups: NpsSheetImportSummary | null;
}

/**
 * Upload the client's NPS export.
 *
 * Re-uploading the same workbook is the expected operation, not a mistake —
 * she sends the whole file each time and the server keys every row on its
 * submission, so a second upload updates the rows it already has.
 */
export function useImportNpsSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ file }: { file: File }) => {
      const form = new FormData();
      form.append("file", file);
      const { data } = await api.post<NpsImportResult>("/crm/nps/import", form, {
        /*
         * Clearing the header is not optional: the shared axios instance
         * defaults to application/json, which axios reads as an instruction to
         * serialise the FormData as JSON — the file silently disappears and the
         * server answers "No file uploaded".
         */
        headers: { "Content-Type": undefined },
        transformRequest: [(value) => value],
        // Every row is matched against the walk-in register with its own query,
        // so a year of submissions takes minutes; the shared 15s default would
        // abandon an import that is still running server-side.
        timeout: 300_000,
      });
      return data;
    },
    onSuccess: () => {
      // A matched submission also closes its walk-in row and cancels a pending
      // reminder, so the Feedback screens are stale too.
      void qc.invalidateQueries({ queryKey: ["nps"] });
      void qc.invalidateQueries({ queryKey: ["feedback"] });
    },
  });
}

export function useNpsUpdates(opts: { stage?: NpsStage; take?: number } = {}) {
  const storeId = useStoreKey();
  return useQuery({
    queryKey: ["nps", "updates", storeId, opts.stage ?? "all", opts.take ?? 100],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (opts.stage) params.set("stage", opts.stage);
      params.set("take", String(opts.take ?? 100));
      const { data } = await api.get<{ rows: NpsUpdateRow[]; total: number }>(
        `/crm/nps/updates?${params.toString()}`,
      );
      return data;
    },
  });
}

export function useNpsResponses(opts: { matchState?: string } = {}) {
  const storeId = useStoreKey();
  return useQuery({
    queryKey: ["nps", "responses", storeId, opts.matchState ?? "all"],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (opts.matchState) params.set("matchState", opts.matchState);
      const { data } = await api.get<{ rows: NpsResponseRow[]; total: number }>(
        `/crm/nps/responses?${params.toString()}`,
      );
      return data;
    },
  });
}

/* ------------------------------------------------ Google Sheets connection */

export interface NpsSyncStatus {
  /** The address she has to share both sheets with. Null if the server has none. */
  serviceAccountEmail: string | null;
  /**
   * Whether the SERVER can sync at all. Separate from `status` because a
   * missing service account is not something she can fix by pasting a better
   * link, and a screen that told her to try again would loop her.
   */
  serverReady: boolean;
  responsesUrl: string | null;
  followupsUrl: string | null;
  status: string;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface NpsSyncConnected {
  integrationId: string;
  responsesSheet: string;
  followupsSheet: string | null;
  responseRows: number;
  followupRows: number;
}

export function useNpsSyncStatus() {
  return useQuery({
    queryKey: ["nps", "sync"],
    queryFn: async () => (await api.get<NpsSyncStatus>("/crm/nps/sync")).data,
  });
}

/**
 * Save the links. The server reads both before it writes, so a success here
 * means the fifteen-minute job will succeed too — which is the only reason
 * this is worth pressing rather than just saving and hoping.
 */
export function useConnectNpsSheets() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { responsesUrl: string; followupsUrl?: string }) =>
      (await api.post<NpsSyncConnected>("/crm/nps/sync", input)).data,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["nps"] });
      void qc.invalidateQueries({ queryKey: ["feedback"] });
    },
  });
}

/** Pull now, down the same path the schedule uses. */
export function useRunNpsSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<NpsImportResult>("/crm/nps/sync/run", {})).data,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["nps"] });
      void qc.invalidateQueries({ queryKey: ["feedback"] });
    },
  });
}
