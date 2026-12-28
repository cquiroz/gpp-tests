import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import {
  PROPOSAL_ATTACHMENT_FIXTURE,
  attachmentUploadRequest,
  proposalAttachments,
} from "../../lib/attachments.js";
import { stackEndpoints } from "../../lib/endpoints.js";
import type { Operation } from "../../lib/odb-operations.js";

/**
 * Direct GraphQL access for the journey's read-back assertions (spec §5).
 *
 * Every browser step is followed by a query straight to the ODB, which is what separates
 * "the backend broke" from "the frontend broke" when a run goes red. The read-back must run
 * as the *same* identity as the browser session: a guest sees only its own programs, so a
 * second guest would legitimately see nothing.
 */

export const endpoints = stackEndpoints(process.env);

export class GraphQLError extends Error {
  constructor(
    readonly operationName: string,
    readonly errors: unknown[],
  ) {
    super(
      `${operationName} failed: ${JSON.stringify(errors, null, 2).slice(0, 2000)}`,
    );
    this.name = "GraphQLError";
  }
}

export type AttachmentType = "science" | "team" | "finder" | "mos_mask" | "pre_imaging" | "custom_sed";

export interface UploadedAttachment {
  id: string;
  attachmentType: AttachmentType;
  fileName: string;
  /** Bytes sent, for the read-back's `fileSize`. */
  size: number;
}

export class OdbClient {
  constructor(
    private readonly token: () => Promise<string>,
    private readonly url: string = endpoints.odbGraphqlUrl,
    private readonly restUrl: string = endpoints.odbRestUrl,
  ) {}

  /**
   * Uploads one attachment over the ODB's REST route (ticket 028) and returns the new
   * attachment id. The request itself comes from `lib/attachments.js`, shared with k6.
   */
  async upload(args: {
    programId: string;
    attachmentType: AttachmentType;
    fileName: string;
    description?: string;
    body: Uint8Array;
  }): Promise<UploadedAttachment> {
    const request = attachmentUploadRequest({ odbRestUrl: this.restUrl, ...args });
    const response = await fetch(request.url, {
      method: request.method,
      headers: { ...request.headers, authorization: `Bearer ${await this.token()}` },
      body: args.body as BodyInit,
    });
    const text = (await response.text()).trim();
    if (!response.ok) {
      throw new Error(
        `${request.operationName} ${args.attachmentType} ${args.fileName}: ` +
          `HTTP ${response.status} ${text.slice(0, 300)}`,
      );
    }
    return {
      id: text,
      attachmentType: args.attachmentType,
      fileName: args.fileName,
      size: args.body.byteLength,
    };
  }

  /** Runs an operation and returns `data`, throwing on any GraphQL error. */
  async run<T = any>(operation: Operation): Promise<T> {
    const { data } = await this.runWithText<T>(operation);
    return data;
  }

  /**
   * Like {@link run}, plus the response body as sent. `JSON.parse` rounds integers above 2^53,
   * such as the ODB's 64-bit offset seeds, so compare those on the text.
   */
  async runWithText<T = any>(operation: Operation): Promise<{ data: T; text: string }> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await this.token()}`,
      },
      body: JSON.stringify({
        operationName: operation.operationName,
        query: operation.query,
        variables: operation.variables,
      }),
    });

    if (!response.ok) {
      throw new GraphQLError(operation.operationName, [
        { httpStatus: response.status, body: (await response.text()).slice(0, 1000) },
      ]);
    }

    const text = await response.text();
    const payload = JSON.parse(text) as {
      data?: T;
      errors?: unknown[];
    };
    if (payload.errors?.length) {
      throw new GraphQLError(operation.operationName, payload.errors);
    }
    if (payload.data === undefined) {
      throw new GraphQLError(operation.operationName, [
        { message: "response carried neither data nor errors" },
      ]);
    }
    return { data: payload.data, text };
  }
}

/** The fixture PDF both suites upload, read from the repo root. */
export function proposalAttachmentFixture(): Uint8Array {
  return readFileSync(new URL(`../../${PROPOSAL_ATTACHMENT_FIXTURE}`, import.meta.url));
}

/**
 * The two uploads a proposal needs before the ODB (and Explore) will submit it: the Science
 * and the Team attachment, both the fixture PDF under distinct names.
 */
export async function uploadProposalAttachments(
  odb: OdbClient,
  programId: string,
  label?: string,
): Promise<UploadedAttachment[]> {
  const body = proposalAttachmentFixture();
  const uploaded: UploadedAttachment[] = [];
  for (const file of proposalAttachments(label)) {
    uploaded.push(await odb.upload({ programId, ...file, body }));
  }
  return uploaded;
}

/**
 * The guest identity shared by the browser and the read-back client.
 *
 * SSO issues 10-minute JWTs and a permanent `lucuma-refresh-token` cookie (spec §4). The
 * journey can outlive one JWT, so the token is refreshed from the browser context's cookie
 * rather than captured once — the same mechanism Explore itself uses.
 */
export class GuestSession {
  private token: string | undefined;
  private issuedAt = 0;

  private constructor(private readonly context: BrowserContext) {}

  /**
   * Starts watching for the guest login Explore performs, so the journey's first token is
   * the browser's own. Attach this *before* clicking "Continue as Guest".
   */
  static watch(page: Page): GuestSession {
    const session = new GuestSession(page.context());
    page.on("response", (response) => {
      if (!response.url().includes("/api/v1/auth-as-guest")) return;
      void response
        .text()
        .then((body) => session.accept(body))
        .catch(() => {
          /* the journey falls back to a cookie refresh */
        });
    });
    return session;
  }

  private accept(body: string) {
    const token = body.trim().replace(/^"|"$/g, "");
    if (token.startsWith("ey")) {
      this.token = token;
      this.issuedAt = Date.now();
    }
  }

  /** A JWT with life left in it, refreshed through the browser's session cookie. */
  async jwt(): Promise<string> {
    const ageSeconds = (Date.now() - this.issuedAt) / 1000;
    if (this.token && ageSeconds < 8 * 60) return this.token;

    const cookies = await this.context.cookies();
    const refresh = cookies.find((c) => c.name === "lucuma-refresh-token");
    if (!refresh) {
      if (this.token) return this.token;
      throw new Error(
        "no guest JWT and no lucuma-refresh-token cookie — did the guest login happen?",
      );
    }

    const response = await fetch(endpoints.ssoRefreshUrl, {
      method: "POST",
      headers: { cookie: `${refresh.name}=${refresh.value}` },
    });
    if (!response.ok) {
      throw new Error(
        `refresh-token returned ${response.status}; the guest session is gone`,
      );
    }
    this.accept(await response.text());
    if (!this.token) throw new Error("refresh-token returned no JWT");
    return this.token;
  }

  client(): OdbClient {
    return new OdbClient(() => this.jwt());
  }
}

/**
 * Poll until `check` returns a value, for assertions on results a background worker
 * produces. `obscalc` computes execution digests asynchronously, so the calculated-results
 * assertion is eventually-consistent by nature (spec §5 scenario 3).
 */
export async function eventually<T>(
  description: string,
  check: () => Promise<T | undefined>,
  { timeoutMs = 120_000, intervalMs = 3_000 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined && value !== null) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out after ${timeoutMs}ms waiting for ${description}` +
          (lastError ? `; last error: ${lastError}` : ""),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
