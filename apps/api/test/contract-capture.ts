/**
 * M-1 (BE-A02-10): the REAL responses of the API, kept by the e2e specs that drive the payment contract, are checked against the fragment
 * docs/contracts/paiement-agregateurs.openapi.json by test/contract-fragment.check.mjs (`npm run test:contract`, called by `test:e2e`).
 * RF_CONTRACT_CAPTURE names a DIRECTORY: each spec writes its own `<name>.json` there (two specs never overwrite each other). Without the
 * variable nothing is written.
 */
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

export interface CapturedResponse {
  method: string;
  path: string;
  status: number;
  body: unknown;
  /** Request headers worth checking against the contract (only `x-rf-client-capabilities` today). */
  request_headers?: Record<string, string>;
}

export class ContractCapture {
  readonly rows: CapturedResponse[] = [];

  constructor(private readonly name: string) {}

  /** Keeps the response and gives it back, so that a call site reads `const r = cap.keep('get', path, await http.get(path))`. */
  keep<T extends { status: number; body: unknown }>(method: string, path: string, r: T, requestHeaders?: Record<string, string>): T {
    this.rows.push({ method: method.toLowerCase(), path, status: r.status, body: r.body, ...(requestHeaders ? { request_headers: requestHeaders } : {}) });
    return r;
  }

  /** Writes `<RF_CONTRACT_CAPTURE>/<name>.json` (afterAll). */
  flush(): void {
    const dir = process.env.RF_CONTRACT_CAPTURE;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${this.name}.json`), JSON.stringify(this.rows));
  }
}
