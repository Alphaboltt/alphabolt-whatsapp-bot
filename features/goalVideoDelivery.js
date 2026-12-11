// Per-group goal-video delivery ledger (2026-12-10).
// Two engines can now send the same @Futbol_Goals_Highlights goal video:
// liveScores (goal hunt to isLiveScoreOn groups) and unitedNews (United
// match goals to isUnitedNewsOn groups). A group with both toggles on must
// get the video ONCE. Both engines claim (caption, group) here before
// sending: the insert is atomic, so whichever engine claims first sends,
// the other sees the claim and skips that group. Caption identity (not
// post id) is used so a duplicate post of the same goal also dedupes.
// A failed send releases its claim so the other engine / a later retry
// can still deliver. DB failure fails open (send anyway): a rare double
// is better than a lost goal video.
import mdClient from "../db/client.js";

const col = () => mdClient.db("MyBotDataDB").collection("GoalVideoDeliveries");

// Returns { claimed: true } when this caller may send, or
// { claimed: false, alreadySent } / { claimed: false, inFlight } when
// another engine already delivered or is delivering to this group.
const claimGoalVideoDelivery = async (identity, jid, via) => {
  const _id = `${identity}@@${jid}`;
  try {
    await col().insertOne({ _id, identity, jid, via, status: "sending", claimedAt: new Date() });
    return { claimed: true };
  } catch (err) {
    if (err?.code === 11000) {
      try {
        const doc = await col().findOne({ _id }, { projection: { status: 1, claimedAt: 1 } });
        // A claim stuck in "sending" for over 10 minutes belongs to a
        // crashed/restarted process; take it over so the video is not lost.
        if (doc?.status === "sending" && Date.now() - new Date(doc.claimedAt).getTime() > 10 * 60_000) {
          const taken = await col().findOneAndUpdate(
            { _id, status: "sending", claimedAt: doc.claimedAt },
            { $set: { via, claimedAt: new Date() } },
          );
          if (taken) return { claimed: true };
        }
        return { claimed: false, alreadySent: doc?.status === "sent", inFlight: doc?.status === "sending" };
      } catch {
        return { claimed: false, alreadySent: true };
      }
    }
    console.error("[goalVideoDelivery] claim failed, sending anyway:", err.message);
    return { claimed: true, unrecorded: true };
  }
};

const completeGoalVideoDelivery = async (identity, jid) => {
  try {
    await col().updateOne(
      { _id: `${identity}@@${jid}` },
      { $set: { status: "sent", sentAt: new Date() } },
    );
  } catch {}
};

const releaseGoalVideoDelivery = async (identity, jid, via) => {
  try {
    await col().deleteOne({ _id: `${identity}@@${jid}`, status: "sending", via });
  } catch {}
};

export { claimGoalVideoDelivery, completeGoalVideoDelivery, releaseGoalVideoDelivery };
