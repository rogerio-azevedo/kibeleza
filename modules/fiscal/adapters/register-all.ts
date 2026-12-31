import "server-only";
import { registerFiscalAdapter } from "../adapter-contract";
import { nfce65Adapter, nfe55Adapter } from "./merchandise-adapter";
import { nfseNationalAdapter } from "./nfse-adapter";

let registered = false;

export function ensureFiscalAdaptersRegistered(): void {
  if (registered) return;
  registerFiscalAdapter(nfseNationalAdapter);
  registerFiscalAdapter(nfe55Adapter);
  registerFiscalAdapter(nfce65Adapter);
  registered = true;
}
