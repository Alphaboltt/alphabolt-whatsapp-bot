// Auth state wiring (Stage 6).
//
// The session store implementations live in utils/sessionStore.js (the
// factory) and utils/fileSessionStore.js (the file backend). This file
// keeps the import names the rest of the bot already uses, so
// core/socket.js, routes/admin.js, commands/owner/logout.js and the
// scripts keep working with no changes.
//
//   useMongoDBAuthState()   legacy entry point. Routes through the store
//                           factory: MongoDB when SESSION_STORE is unset,
//                           the file store when SESSION_STORE=file. Kept
//                           under its old name so the socket still starts
//                           exactly as before; new code should call
//                           useSessionAuthState() instead.
//   useSessionAuthState()   the canonical entry point, same behaviour.
//   clearMongoDBAuthState() clears the MongoDB AuthState collection only.
//                           For the file store, use clearFileAuthState()
//                           from utils/fileSessionStore.js, or the factory
//                           createSessionStore().clear().
//   getAuthStateStats()     stats for the MongoDB AuthState collection
//                           only. File-store stats live in
//                           utils/fileSessionStore.js (getFileAuthStateStats),
//                           or the factory createSessionStore().getStats().
import {
  createSessionStore,
  useSessionAuthState,
  clearMongoAuthState,
  getMongoAuthStateStats,
} from "../utils/sessionStore.js";

// Legacy entry point, kept for core/socket.js. Now routes through the
// factory so SESSION_STORE=file takes effect on the next restart with no
// socket change. MongoDB remains the default with zero behaviour change
// when the variable is unset.
const useMongoDBAuthState = async () => useSessionAuthState();

// MongoDB-only helpers, unchanged. They always touch the MongoDB
// AuthState collection, whatever SESSION_STORE says.
const clearMongoDBAuthState = async () => clearMongoAuthState();
const getAuthStateStats = async () => getMongoAuthStateStats();

export {
  useMongoDBAuthState,
  useSessionAuthState,
  clearMongoDBAuthState,
  getAuthStateStats,
  createSessionStore,
};
