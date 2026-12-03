import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
// One definition of the attempt tally, shared with the customer screen: two
// copies of this shape would be two places to forget a field.
import type { CallAttempts } from "@/lib/queries/crm";

/**
 * The calling / follow-up workspace.
 *
 * The summary is fetched SEPARATELY from the queue on purpose. They are two
 * endpoints because they answer two different questions: how much work exists,
 * and which page of it am I looking at. Deriving the first from the second is
 * the bug this whole screen is built to avoid.
 */

export type CallingBucket = "overdue" | "today" | "upcoming" | "completed";

export interface CallingSummary {
  overdue: number;
  dueToday: number;
  upcoming: number;
  completed: number;
  completedWithinDays: number;
  dayStart: string;
  dayEnd: string;
  /** The branch's zone the day boundaries were drawn in. */
  timezone: string;
}

export interface QueueTask {
  id: string;
  title: string;
  detail: string | null;
  priority: string;
  status: string;
  dueDate: string | null;
  completedAt: string | null;
  createdAt: string;
  storeId: string | null;
  assignee: { id: string | null; name: string } | null;
  customer: {
    id: string;
    name: string;
    customerId: string | null;
    contact: string | null;
    /**
     * Whether `contact` is a real number rather than `••••1122`. A masked
     * number must never become a `tel:` link — it looks identical to a working
     * one and dials nothing.
     */
    canDial: boolean;
  } | null;
  lead: {
    id: string;
    ref: string | null;
    stage: string;
    source: string;
    interest: string | null;
  } | null;
  /** Whole days past due at the branch: >0 late, 0 due today, <0 still ahead. */
  overdueDays: number | null;
}

export interface CallRow {
  id: string;
  direction: string;
  provider: string;
  disposition: string | null;
  notes: string | null;
  startedAt: string;
  durationSec: number | null;
  from: string | null;
  to: string | null;
  recording: { url: string; expiresAt: string | null } | null;
  recordingState: "none" | "expired" | "available";
  transcript: string | null;
  transcriptSource: string | null;
  summary: string | null;
  summarySource: string | null;
}

export interface CallingWorkspace {
  task: {
    id: string;
    title: string;
    detail: string | null;
    priority: string;
    status: string;
    dueDate: string | null;
    completedAt: string | null;
    storeId: string | null;
    assignee: string | null;
    assigneeId: string | null;
  };
  customer: {
    id: string;
    name: string;
    customerId: string | null;
    contact: string | null;
    /** See QueueTask.customer.canDial. */
    canDial: boolean;
    city: string | null;
    customerSince: string;
    blocked: boolean;
    totalOrders: number;
    /** null when there is no order history at all — never a fabricated zero. */
    totalSpend: string | null;
    totalVisits: number;
    lastVisitAt: string | null;
    lastVisitStore: { id: string; name: string } | null;
    lastAttendedBy: { id: string; name: string } | null;
    /**
     * How many times anybody has rung this customer, and how often they were
     * reached — the same figure the customer screen shows, off the same
     * `callAttemptsForParty`, so the queue and the record cannot disagree.
     *
     * Declared here rather than cast at the point of use: the server has always
     * sent it, and a payload field missing from the type is a field the next
     * reader does not know exists. `null` when nobody has rung yet, which is
     * not the same as nobody answering.
     */
    callAttempts: CallAttempts | null;
  } | null;
  lead: {
    id: string;
    ref: string | null;
    stage: string;
    source: string;
    interest: string | null;
    value: string | null;
    createdAt: string;
    store: { id: string; name: string } | null;
    owner: { id: string; name: string } | null;
  } | null;
  notes: {
    id: string;
    body: string;
    /** 'note' | 'call' | 'visit' | 'whatsapp' — how the note was captured. */
    kind: string;
    author: string | null;
    createdAt: string;
  }[];
  activity: {
    id: string;
    type: string;
    summary: string;
    channel: string | null;
    occurredAt: string;
  }[];
  calls: CallRow[];
}

/**
 * Dispositions every business shares. A tenant can send any string, so this is
 * a starting list rather than a closed set — "prescription collected" means
 * nothing to a jeweller and "ring resized" means nothing to a clinic.
 */
export const CALL_DISPOSITIONS = [
  { value: "connected", label: "Spoke to them" },
  { value: "no_answer", label: "No answer" },
  { value: "busy", label: "Busy" },
  { value: "callback", label: "Asked to call back" },
  { value: "not_interested", label: "Not interested" },
  { value: "wrong_number", label: "Wrong number" },
  { value: "do_not_contact", label: "Asked not to be contacted" },
];

export function useCallingSummary(params: { mine?: boolean; storeId?: string } = {}) {
  return useQuery({
    queryKey: ["calling", "summary", params],
    queryFn: async () => {
      const { data } = await api.get<CallingSummary>("/calling/summary", { params });
      return data;
    },
  });
}

export function useCallingQueue(params: {
  bucket?: CallingBucket;
  mine?: boolean;
  storeId?: string;
  priority?: string;
  search?: string;
}) {
  return useQuery({
    queryKey: ["calling", "queue", params],
    queryFn: async () => {
      const { data } = await api.get<{ items: QueueTask[]; nextCursor: string | null }>(
        "/calling/queue",
        { params: { ...params, limit: 50 } },
      );
      return data;
    },
  });
}

/**
 * The tasks a call session walks: everything OVERDUE, then everything due
 * TODAY, fetched at the moment the session starts.
 *
 * Fetched here rather than snapshotted from whichever tab is open, because the
 * button sits beside all four buckets: started from "Upcoming" it used to walk
 * calls that are not owed yet, and on an empty "Due today" it silently did
 * nothing at all. A session is work owed NOW, which is exactly these two
 * buckets and nothing else.
 */
export async function fetchSessionQueue(params: { mine?: boolean; search?: string }) {
  const load = async (bucket: CallingBucket) => {
    const { data } = await api.get<{ items: QueueTask[]; nextCursor: string | null }>(
      "/calling/queue",
      { params: { ...params, bucket, limit: 100 } },
    );
    return data.items;
  };
  const [overdue, today] = await Promise.all([load("overdue"), load("today")]);
  return [...overdue, ...today];
}

export function useCallingWorkspace(taskId: string | undefined) {
  return useQuery({
    queryKey: ["calling", "task", taskId],
    enabled: Boolean(taskId),
    queryFn: async () => {
      const { data } = await api.get<CallingWorkspace>(`/calling/tasks/${taskId}`);
      return data;
    },
  });
}

export function useLogCall() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      taskId,
      ...body
    }: {
      taskId: string;
      disposition: string;
      direction?: string;
      notes?: string;
      durationSec?: number;
      then?: "complete" | "reschedule" | "leave";
      rescheduleTo?: string;
    }) => {
      const { data } = await api.post<{
        callId: string;
        taskStatus: string;
        rescheduledTo: string | null;
      }>(`/calling/tasks/${taskId}/calls`, body);
      return data;
    },
    onSuccess: () => {
      // Both, because logging a call changes the queue AND every KPI above it.
      void qc.invalidateQueries({ queryKey: ["calling"] });
    },
  });
}
