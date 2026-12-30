const STORAGE_KEY = "z3:add-device-offer";

/** Joining in a browser may have been the wrong choice, so the app offers another device once. */
export function offerAnotherDevice() {
  try {
    localStorage.setItem(STORAGE_KEY, "1");
  } catch {}
}

export function readOffer(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function endOffer() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}
