import fs from "fs";
import util from "util";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { commandRegistry } from "./commandRegistry.js";
import { pluginManager } from "./pluginManager.js";

const readdir = util.promisify(fs.readdir);

// ES module equivalent of __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const mainPath = path.join(__dirname, "../commands/");

// Alias -> handler maps, owned by the command registry. These are the same
// live objects the dispatcher reads, so commands registered later (Stage 4
// plugins) are visible to the dispatcher without a reload.
const commandsPublic = commandRegistry.commands.public;
const commandsMembers = commandRegistry.commands.members;
const commandsAdmins = commandRegistry.commands.admins;
const commandsOwners = commandRegistry.commands.owner;

// Populated once by addCommands() and reused by cmdToText() — avoids re-scanning
// and re-importing every command file on every -help/-owner/-admin call.
const publicDetails = commandRegistry.details.public;
const groupDetails = commandRegistry.details.members;
const adminDetails = commandRegistry.details.admins;
const ownerDetails = commandRegistry.details.owner;

const loadCommands = async (dirPath, commandsObj, cmdDetails, folder) => {
  let filenames = await readdir(dirPath);
  for (const file of filenames) {
    if (file.endsWith(".js")) {
      try {
        // Use dynamic import for ESM
        // Convert Windows path to file:// URL for proper ESM import
        const filePath = path.join(dirPath, file);
        const fileUrl = pathToFileURL(filePath).href;
        const module = await import(fileUrl);

        // Commands export a function that returns the command object
        const commandFunc = module.default;
        if (!commandFunc || typeof commandFunc !== "function") {
          console.warn(`⚠️ Warning: ${file} does not export a function`);
          continue;
        }

        // Call the function to get the command info
        const cmd_info = commandFunc();

        // Validate command structure
        if (!cmd_info) {
          console.warn(`⚠️ Warning: ${file} function returned null/undefined`);
          continue;
        }
        if (!cmd_info.cmd || !Array.isArray(cmd_info.cmd)) {
          console.warn(`⚠️ Warning: ${file} has invalid cmd array:`, cmd_info.cmd);
          continue;
        }
        if (!cmd_info.handler || typeof cmd_info.handler !== "function") {
          console.warn(`⚠️ Warning: ${file} has invalid handler`);
          continue;
        }

        // Register every alias plus the help menu detail entry. The registry
        // warns and skips duplicates instead of silently overwriting.
        commandRegistry.registerCommand(folder, cmd_info);
      } catch (error) {
        console.error(`❌ Error loading ${file}:`, error.message);
      }
    }
  }
};

const addCommands = async () => {
  console.log("📦 Loading commands...");
  await loadCommands(mainPath + "public/", commandsPublic, publicDetails, "public");
  console.log(`✅ Loaded ${Object.keys(commandsPublic).length} public commands`);
  await loadCommands(mainPath + "group/members/", commandsMembers, groupDetails, "members");
  console.log(`✅ Loaded ${Object.keys(commandsMembers).length} member commands`);
  await loadCommands(mainPath + "group/admins/", commandsAdmins, adminDetails, "admins");
  console.log(`✅ Loaded ${Object.keys(commandsAdmins).length} admin commands`);
  await loadCommands(mainPath + "owner/", commandsOwners, ownerDetails, "owner");
  console.log(`✅ Loaded ${Object.keys(commandsOwners).length} owner commands`);

  await loadPlugins();

  console.log("🎉 All commands loaded successfully!");
};

// Stage 4 plugins: loaded after the core commands, best-effort. A failed
// plugin is marked failed in its manifest and never throws the boot.
const loadPlugins = async () => {
  try {
    const results = await pluginManager.loadAllPlugins();
    const loaded = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    console.log(`🔌 Loaded ${loaded} plugin${loaded === 1 ? "" : "s"}`);
    for (const failure of failed) {
      console.warn(`⚠️ Plugin "${failure.name}" failed to load: ${failure.error}`);
    }
  } catch (error) {
    console.error("❌ Error loading plugins (continuing without them):", error.message);
  }
};

let commandsLoaded = false;
const commandsReadyPromise = addCommands().then(() => {
  commandsLoaded = true;
});

// Reuses the details collected once by addCommands() instead of re-scanning and
// re-importing every command file on every call (was happening on every -help/-owner/-admin).
const cmdToText = async () => {
  if (!commandsLoaded) await commandsReadyPromise;
  return {
    publicCommands: publicDetails,
    groupCommands: groupDetails,
    adminCommands: adminDetails,
    ownerCommands: ownerDetails,
    directCommands: publicDetails,
  };
};

export {
  commandsPublic,
  commandsMembers,
  commandsAdmins,
  commandsOwners,
  cmdToText,
  commandsReadyPromise,
  commandsLoaded,
  loadPlugins,
};
