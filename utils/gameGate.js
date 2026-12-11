// Owner-only game starts (2026-12-11, owner order: games were being
// over-used in groups). Only the two owner numbers in MY_NUMBER may START
// a game. Once started, normal players can still join/answer/play.
// Gate on msgInfoObj.isStrictOwner — owner numbers only, NOT sudo helpers
// (msgInfoObj.isOwner includes sudo). Group admins are not allowed either.
export const GAME_START_REFUSAL = "🚫 Only Alphabolt can start games.";

export const canStartGame = (msgInfoObj) => msgInfoObj?.isStrictOwner === true;

export const denyGameStart = (msgInfoObj) => !canStartGame(msgInfoObj);
