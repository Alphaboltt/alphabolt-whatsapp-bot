// -truecaller <number>: look up a phone number.
// Name lookup needs a Truecaller account token: set TRUECALLER_TOKEN in
// .env and the command queries Truecaller's search API with it. Without
// a token there is no free name route, so the command does local
// parsing instead (country, Nigerian carrier by prefix, format check)
// and says plainly that the name needs a token. It never invents a name.
import axios from "axios";

// Calling code -> country (common ones; longest match wins).
const COUNTRY_CODES = {
  1: "USA / Canada",
  7: "Russia / Kazakhstan",
  20: "Egypt",
  27: "South Africa",
  30: "Greece",
  31: "Netherlands",
  32: "Belgium",
  33: "France",
  34: "Spain",
  39: "Italy",
  41: "Switzerland",
  43: "Austria",
  44: "United Kingdom",
  45: "Denmark",
  46: "Sweden",
  47: "Norway",
  48: "Poland",
  49: "Germany",
  52: "Mexico",
  55: "Brazil",
  61: "Australia",
  64: "New Zealand",
  65: "Singapore",
  81: "Japan",
  82: "South Korea",
  86: "China",
  90: "Turkey",
  91: "India",
  92: "Pakistan",
  94: "Sri Lanka",
  212: "Morocco",
  213: "Algeria",
  216: "Tunisia",
  218: "Libya",
  220: "Gambia",
  221: "Senegal",
  223: "Mali",
  225: "Côte d'Ivoire",
  226: "Burkina Faso",
  227: "Niger",
  228: "Togo",
  229: "Benin",
  230: "Mauritius",
  231: "Liberia",
  232: "Sierra Leone",
  233: "Ghana",
  234: "Nigeria",
  235: "Chad",
  236: "Central African Republic",
  237: "Cameroon",
  238: "Cabo Verde",
  239: "São Tomé and Príncipe",
  240: "Equatorial Guinea",
  241: "Gabon",
  242: "Congo",
  243: "DR Congo",
  244: "Angola",
  245: "Guinea-Bissau",
  246: "British Indian Ocean Territory",
  247: "Ascension Island",
  248: "Seychelles",
  249: "Sudan",
  250: "Rwanda",
  251: "Ethiopia",
  252: "Somalia",
  253: "Djibouti",
  254: "Kenya",
  255: "Tanzania",
  256: "Uganda",
  257: "Burundi",
  258: "Mozambique",
  260: "Zambia",
  261: "Madagascar",
  263: "Zimbabwe",
  264: "Namibia",
  265: "Malawi",
  266: "Lesotho",
  267: "Botswana",
  268: "Eswatini",
  269: "Comoros",
  290: "Saint Helena",
  291: "Eritrea",
  297: "Aruba",
  298: "Faroe Islands",
  299: "Greenland",
  350: "Gibraltar",
  351: "Portugal",
  352: "Luxembourg",
  353: "Ireland",
  354: "Iceland",
  355: "Albania",
  356: "Malta",
  357: "Cyprus",
  358: "Finland",
  359: "Bulgaria",
  370: "Lithuania",
  371: "Latvia",
  372: "Estonia",
  373: "Moldova",
  374: "Armenia",
  375: "Belarus",
  376: "Andorra",
  377: "Monaco",
  378: "San Marino",
  380: "Ukraine",
  381: "Serbia",
  382: "Montenegro",
  383: "Kosovo",
  385: "Croatia",
  386: "Slovenia",
  387: "Bosnia and Herzegovina",
  389: "North Macedonia",
  420: "Czechia",
  421: "Slovakia",
  423: "Liechtenstein",
  852: "Hong Kong",
  853: "Macau",
  855: "Cambodia",
  856: "Laos",
  880: "Bangladesh",
  886: "Taiwan",
  960: "Maldives",
  961: "Lebanon",
  962: "Jordan",
  963: "Syria",
  964: "Iraq",
  965: "Kuwait",
  966: "Saudi Arabia",
  967: "Yemen",
  968: "Oman",
  970: "Palestine",
  971: "UAE",
  972: "Israel",
  973: "Bahrain",
  974: "Qatar",
  975: "Bhutan",
  976: "Mongolia",
  977: "Nepal",
  992: "Tajikistan",
  993: "Turkmenistan",
  994: "Azerbaijan",
  995: "Georgia",
  996: "Kyrgyzstan",
  998: "Uzbekistan",
};

// Nigerian carrier by prefix (original allocation; ported numbers may
// now sit on a different network).
const NG_CARRIERS = [
  ["MTN", ["0803", "0806", "0703", "0706", "0813", "0816", "0810", "0814", "0903", "0906", "0913", "0916", "0704", "07025", "07026"]],
  ["Glo", ["0805", "0807", "0705", "0815", "0811", "0905", "0915"]],
  ["Airtel", ["0802", "0808", "0708", "0812", "0701", "0902", "0901", "0904", "0912", "0907"]],
  ["9mobile", ["0809", "0818", "0817", "0909", "0908"]],
];

export const parsePhoneNumber = (raw) => {
  const input = String(raw || "").trim();
  let digits = input.replace(/\D/g, "");
  if (input.startsWith("+")) {
    // already international
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0") && digits.length === 11) {
    digits = `234${digits.slice(1)}`; // Nigerian local format
  } else if (digits.length === 10 && /^[789]/.test(digits)) {
    digits = `234${digits}`; // Nigerian without leading 0
  }
  const valid = digits.length >= 7 && digits.length <= 15;
  let country = null;
  let countryCode = null;
  for (const len of [3, 2, 1]) {
    const code = digits.slice(0, len);
    if (COUNTRY_CODES[code]) {
      countryCode = code;
      country = COUNTRY_CODES[code];
      break;
    }
  }
  let carrier = null;
  if (countryCode === "234") {
    const local = `0${digits.slice(3)}`;
    for (const [name, prefixes] of NG_CARRIERS) {
      if (prefixes.some((p) => local.startsWith(p))) {
        carrier = name;
        break;
      }
    }
  }
  return {
    input,
    e164: valid ? `+${digits}` : null,
    digits,
    valid,
    country,
    countryCode,
    carrier,
  };
};

export const lookupTruecaller = async (parsed, token, httpGet = axios.get) => {
  const res = await httpGet("https://search5-noneu.truecaller.com/v2/search", {
    params: {
      q: parsed.digits,
      countryCode: parsed.countryCode === "234" ? "NG" : undefined,
      type: 4,
      locAddr: "",
      placement: "SEARCHRESULTS,HISTORY,DETAILS",
      encoding: "json",
    },
    headers: { Authorization: `Bearer ${token}` },
    timeout: 15000,
    validateStatus: () => true,
  });
  if (res.status !== 200) throw new Error(`Truecaller HTTP ${res.status}`);
  const hit = res.data?.data?.[0];
  if (!hit) return null;
  return {
    name: hit.name || null,
    carrier: hit.phones?.[0]?.carrier || null,
    city: hit.addresses?.[0]?.city || null,
    country: hit.addresses?.[0]?.countryCode || null,
  };
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  if (!args[0]) {
    return reply(
      `❌ Provide a phone number.\n_Usage: ${prefix}truecaller <number>_\nExample: ${prefix}truecaller 08031234567`,
    );
  }
  const parsed = parsePhoneNumber(args.join(""));
  if (!parsed.valid) {
    return reply(`❌ *${args.join(" ")}* does not look like a valid phone number.`);
  }
  const lines = [`📞 *${parsed.e164}*`];
  if (parsed.country) lines.push(`Country: ${parsed.country} (+${parsed.countryCode})`);
  if (parsed.carrier) {
    lines.push(`Carrier: ${parsed.carrier} (by prefix, ported numbers may differ)`);
  }
  const token = process.env.TRUECALLER_TOKEN;
  if (token) {
    try {
      const hit = await lookupTruecaller(parsed, token);
      if (hit?.name) lines.push(`Name: ${hit.name}`);
      if (hit?.carrier && !parsed.carrier) lines.push(`Carrier: ${hit.carrier}`);
      if (hit?.city) lines.push(`City: ${hit.city}`);
      if (!hit) lines.push("No Truecaller record found for this number.");
    } catch (err) {
      console.error("[truecaller] lookup failed:", err.message);
      lines.push("Name lookup failed (Truecaller token may be expired).");
    }
  } else {
    lines.push(
      "",
      "Name lookup needs a Truecaller token. Set TRUECALLER_TOKEN in .env to enable it.",
    );
  }
  return reply(lines.join("\n"));
};

export default () => ({
  cmd: ["truecaller"],
  desc: "Look up a phone number: country, carrier, and name with a Truecaller token.",
  usage: "truecaller <number>",
  section: "tools",
  handler,
});
