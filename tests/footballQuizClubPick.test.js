import { describe, it, expect } from "vitest";
import { splitClubPickers } from "../features/footballQuiz.js";

describe("splitClubPickers (club pick is compulsory)", () => {
  it("keeps players who picked a club and kicks out the rest", () => {
    const players = [
      { jid: "111@s.whatsapp.net", name: "A", club: "arsenal" },
      { jid: "222@s.whatsapp.net", name: "B", club: null },
      { jid: "333@s.whatsapp.net", name: "C", club: "chelsea" },
    ];
    const { kept, kicked } = splitClubPickers(players);
    expect(kept.map((p) => p.name)).toEqual(["A", "C"]);
    expect(kicked.map((p) => p.name)).toEqual(["B"]);
  });

  it("kicks out everyone when nobody picked a club", () => {
    const players = [
      { jid: "111@s.whatsapp.net", name: "A", club: null },
      { jid: "222@s.whatsapp.net", name: "B", club: null },
    ];
    const { kept, kicked } = splitClubPickers(players);
    expect(kept).toEqual([]);
    expect(kicked).toHaveLength(2);
  });

  it("kicks out nobody when everyone picked a club", () => {
    const players = [{ jid: "111@s.whatsapp.net", name: "A", club: "arsenal" }];
    const { kept, kicked } = splitClubPickers(players);
    expect(kept).toHaveLength(1);
    expect(kicked).toEqual([]);
  });
});
