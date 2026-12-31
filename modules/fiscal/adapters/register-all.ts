import "server-only";
import { registerFiscalAdapter } from "../adapter-contract";
import { nfseNationalAdapter } from "./nfse-adapter";

let registered = false;

export function ensureFiscalAdaptersRegistered(): void {
  if (registered) return;
  registerFiscalAdapter(nfseNationalAdapter);
  registered = true;
}
