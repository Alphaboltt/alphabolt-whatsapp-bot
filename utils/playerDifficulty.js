// Per-player quiz difficulty (Alphabolt, 2026-12-11).
//
// The owner's numbers always get EASY questions; 2347058929158 (and the
// previously hard-listed 2347060454849) always get HARD questions, in
// every game that supports difficulty. Everyone else is neutral ("any")
// and falls back to that game's default tiering.
//
// Matching is on the last 10 digits of the number, so +234, 234, 0 and
// bare forms of the same number all match.
export const EASY_NUMBERS = ["5519003377", "7065552478"];
export const HARD_NUMBERS = ["7058929158", "7060454849"];

export const playerDifficulty = (num) => {
  const digits = String(num || "").replace(/\D/g, "");
  if (EASY_NUMBERS.some((n) => digits.endsWith(n))) return "easy";
  if (HARD_NUMBERS.some((n) => digits.endsWith(n))) return "hard";
  return "any";
};
