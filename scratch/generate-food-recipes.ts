/**
 * Writes a recipe (ingredients, method, tips) for every food in the master food list with Gemini,
 * into src/services/Diet/data/food-recipes.ts, plus a review sheet (CSV). The backend copies that
 * file into DietFoodRecipes at startup, so patients only ever see recipes that are in the repo.
 *
 *   npm run generate-food-recipes -- --key-file <.env holding GEMINI_API_KEY> [options]
 *
 *   --key-file <path>  env file to read GEMINI_API_KEY (and GEMINI_MODEL) from; falls back to the
 *                      process environment / backend .env
 *   --cache <path>     answers kept between runs (default D:/claude-work/clinicx-recipes/cache.json),
 *                      so a re-run only asks for foods that have no good answer yet
 *   --review <path>    the review sheet (default ../test-evidence/diet-recipes/recipes-review.csv)
 *   --only "<name>"    ask again for this food only (repeatable), ignoring its cached answer
 *   --limit <n>        ask for at most n foods this run
 *
 * Every answer is checked: the recipe must keep the food's type (no egg or meat in a Veg food, no
 * dairy or honey in a Vegan one), and a food is only marked Jain-friendly when the AI says so AND
 * none of its ingredients is on the Jain list (onion, garlic, potato and other root vegetables,
 * mushroom, honey, egg, meat). A recipe that breaks its food type is asked for again with the
 * problem named; one that still breaks it is left out and listed in the review sheet.
 */
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { AppDataSource } from "../src/config/database.js";

dotenv.config();

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const OUT_FILE = path.resolve("src/services/Diet/data/food-recipes.ts");

// --- arguments ---
const args = process.argv.slice(2);
const argValue = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
};
const only = args.flatMap((a, i) => (a === "--only" && args[i + 1] ? [args[i + 1].toLowerCase()] : []));
const limitArg = argValue("--limit");
const limit = limitArg !== undefined && Number.isFinite(Number(limitArg)) ? Number(limitArg) : Infinity;
const cacheFile = path.resolve(argValue("--cache") || "D:/claude-work/clinicx-recipes/cache.json");
const reviewFile = path.resolve(argValue("--review") || "../test-evidence/diet-recipes/recipes-review.csv");

let apiKey = (process.env.GEMINI_API_KEY || "").trim();
let model = (process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
const keyFile = argValue("--key-file");
if (keyFile) {
    const env = dotenv.parse(fs.readFileSync(keyFile));
    apiKey = (env.GEMINI_API_KEY || apiKey).trim();
    model = (env.GEMINI_MODEL || model).trim();
}

// --- checks ---
interface Food {
    Id: number;
    Name: string;
    Category: string;
    FoodType: string;
    ServingSize: string | null;
    CaloriesPerServing: number;
    ProteinG: number;
    CarbsG: number;
    FatG: number;
    FiberG: number;
}

export interface Recipe {
    recipeName: string;
    prepMinutes: number | null;
    cookMinutes: number | null;
    ingredients: { item: string; amount: string }[];
    steps: string[];
    tips: string | null;
    aiJainFriendly: boolean;
}

const words = (list: string[]) => new RegExp(`\\b(${list.join("|")})\\b`, "i");
const MEAT = words(["chicken", "mutton", "lamb", "goat meat", "beef", "pork", "ham", "bacon", "fish", "prawns?", "shrimps?", "crabs?", "lobster", "squid", "meat", "keema", "sausages?", "gelatine?", "anchov(y|ies)", "tuna", "salmon", "sardines?", "mackerel", "rohu", "pomfret", "surmai", "liver"]);
const EGG = /\beggs?\b|\begg (white|yolk)s?\b/i;
// Dairy (and honey) a vegan food must not have; plant "milks" and nut butters are fine.
const DAIRY = /\b(milk|curd|yogh?urt|paneer|ghee|butter|cheese|cream|khoa|khoya|mawa|buttermilk|chhaas|lassi|whey|malai|condensed milk|honey)\b/i;
const PLANT_DAIRY = /\b(coconut|soy|soya|almond|oat|rice|cashew|peanut|plant[- ]based|vegan)\s+(milk|curd|yogh?urt|butter|cream|cheese)\b|\b(peanut|almond|cashew|nut|seed)\s+butter\b|\bcocoa butter\b/gi;
// Not eaten on a Jain diet. Dry ginger (sonth) and turmeric powder are fine; fresh ginger is not.
const NOT_JAIN = words(["onions?", "spring onions?", "shallots?", "leeks?", "garlic", "potato(es)?", "aloo", "sweet potato(es)?", "shakarkandi", "carrots?", "gajar", "radish(es)?", "mooli", "beetroots?", "beets?", "turnips?", "yams?", "suran", "jimikand", "elephant foot", "arbi", "colocasia", "taro", "mushrooms?", "honey", "cassava", "tapioca", "sabudana"]);
const FRESH_GINGER = /\bginger\b(?![- ]?powder)/i;
const DRY_GINGER = /\b(dry|dried|sonth|saunth)\s+ginger\b|\bginger\s+powder\b/i;

const ingredientText = (r: Recipe) => r.ingredients.map((i) => i.item).join("; ");

/** Food-type problems (a reason to ask again); empty when the recipe keeps the food's type. */
function typeProblems(food: Food, r: Recipe): string[] {
    const text = ingredientText(r);
    const type = food.FoodType.toLowerCase();
    const problems: string[] = [];
    if (type !== "non-veg" && MEAT.test(text)) problems.push(`it is ${food.FoodType} but lists meat or fish (${text.match(MEAT)?.[0]})`);
    if ((type === "veg" || type === "vegan") && EGG.test(text)) problems.push(`it is ${food.FoodType} but lists egg`);
    if (type === "vegan" && DAIRY.test(text.replace(PLANT_DAIRY, ""))) problems.push(`it is Vegan but lists dairy or honey (${text.replace(PLANT_DAIRY, "").match(DAIRY)?.[0]})`);
    return problems;
}

/** Why the recipe isn't Jain, from its ingredients (empty when it could be). */
function jainProblems(food: Food, r: Recipe): string[] {
    const type = food.FoodType.toLowerCase();
    // "Aloo bukhara" is plum, not potato
    const text = ingredientText(r).replace(/\b(aloo|alu) bukhara\b/gi, "plum");
    const problems: string[] = [];
    if (type !== "veg" && type !== "vegan") problems.push(`food type ${food.FoodType}`);
    const hit = text.match(NOT_JAIN);
    if (hit) problems.push(hit[0]);
    if (FRESH_GINGER.test(text.replace(DRY_GINGER, ""))) problems.push("fresh ginger");
    if (EGG.test(text)) problems.push("egg");
    if (MEAT.test(text)) problems.push("meat");
    return problems;
}

// --- Gemini ---
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const minutes = (v: unknown) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= 600 ? n : null;
};

function parseRecipe(raw: any, food: Food): Recipe {
    const ingredients = (Array.isArray(raw?.ingredients) ? raw.ingredients : [])
        .map((i: any) => ({ item: clean(i?.item, 80), amount: clean(i?.amount, 40) }))
        .filter((i: { item: string }) => i.item)
        .slice(0, 25);
    const steps = (Array.isArray(raw?.steps) ? raw.steps : []).map((s: unknown) => clean(s, 300)).filter(Boolean).slice(0, 12);
    if (!ingredients.length) throw new Error("no ingredients");
    if (!steps.length) throw new Error("no steps");
    return {
        recipeName: clean(raw?.recipeName, 80) || food.Name,
        prepMinutes: minutes(raw?.prepMinutes),
        cookMinutes: minutes(raw?.cookMinutes),
        ingredients,
        steps,
        tips: clean(raw?.tips, 300) || null,
        aiJainFriendly: raw?.jainFriendly === true,
    };
}

function promptFor(food: Food, problems: string[]): string {
    const type = food.FoodType.toLowerCase();
    const typeRule =
        type === "vegan" ? "Vegan: no meat, fish, egg, dairy (milk, curd, paneer, ghee, butter, cheese, cream) or honey."
            : type === "veg" ? "Vegetarian: no meat, fish or egg. Dairy is fine."
                : type === "egg" ? "Eggetarian: vegetarian plus egg; no meat or fish."
                    : "Non-vegetarian.";
    const num = (n: number) => Math.round((Number(n) || 0) * 10) / 10;
    return [
        "You are a clinical dietitian in India writing recipes for patients' diet plans.",
        "Write the recipe for ONE serving of this food, as listed, so that it matches the nutrition below.",
        `Food: ${food.Name}`,
        `Category: ${food.Category}`,
        `Food type: ${typeRule}`,
        `One serving: ${food.ServingSize || "1 serving"}`,
        `Nutrition per serving: ${Math.round(Number(food.CaloriesPerServing) || 0)} kcal, protein ${num(food.ProteinG)} g, carbs ${num(food.CarbsG)} g, fat ${num(food.FatG)} g, fibre ${num(food.FiberG)} g.`,
        "Rules:",
        "- Indian home cooking. Healthy method: at most 1 teaspoon of oil or ghee per serving unless the food itself is a fat, oil or fried item by name; no deep frying unless the name says fried.",
        "- Ingredients for one serving, with household measures and grams or ml, e.g. \"1/2 cup (50 g)\".",
        "- 3 to 8 short steps, one sentence each, plain simple English. For a ready-to-eat food (a fruit, milk, nuts, bread, a packaged item) give 1 to 3 steps on how to prepare or serve it.",
        "- tips: one or two short tips for a patient on a diet plan, at most 30 words.",
        "- jainFriendly: true only if the recipe is vegetarian and has no meat, fish, egg, onion, garlic, potato, carrot, radish, beetroot, sweet potato, yam, colocasia, mushroom, fresh ginger or honey.",
        ...(problems.length ? [`Your last answer was wrong: ${problems.join("; ")}. Fix this.`] : []),
        "Reply with JSON only: {\"recipeName\": the dish name as people usually call it (max 60 characters), \"prepMinutes\": integer, \"cookMinutes\": integer (0 if nothing is cooked), \"ingredients\": [{\"item\": string, \"amount\": string}], \"steps\": [string], \"tips\": string, \"jainFriendly\": boolean}",
    ].join("\n");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function askGemini(prompt: string): Promise<any> {
    for (let attempt = 1; ; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 60_000);
        try {
            const response = await fetch(`${GEMINI_URL}/${model}:generateContent`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
                signal: controller.signal,
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: { temperature: 0.2, maxOutputTokens: 2048, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
                }),
            });
            if (response.status === 429 || response.status >= 500) {
                if (attempt >= 5) throw new Error(`Gemini ${response.status} after ${attempt} tries`);
                await sleep([2_000, 5_000, 15_000, 30_000][attempt - 1] ?? 30_000);
                continue;
            }
            if (!response.ok) {
                const body = await response.text().catch(() => "");
                throw new Error(`Gemini ${response.status}: ${body.slice(0, 200)}`);
            }
            const json: any = await response.json();
            const text = (json?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || "").join("").trim();
            return JSON.parse(text.replace(/^```\w*\s*/, "").replace(/\s*```$/, ""));
        } catch (err: any) {
            if (err?.name === "AbortError" && attempt < 3) continue;
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }
}

interface CacheEntry {
    recipe: Recipe | null;
    /** Food-type problems left after the last try (the recipe is then left out). */
    problems: string[];
    error?: string;
    model: string;
    at: string;
}

async function recipeFor(food: Food): Promise<CacheEntry> {
    let problems: string[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
        let recipe: Recipe;
        try {
            recipe = parseRecipe(await askGemini(promptFor(food, problems)), food);
        } catch (err: any) {
            if (attempt === 3) return { recipe: null, problems, error: String(err?.message || err).slice(0, 200), model, at: new Date().toISOString() };
            continue;
        }
        problems = typeProblems(food, recipe);
        if (!problems.length) return { recipe, problems: [], model, at: new Date().toISOString() };
        if (attempt === 3) return { recipe: null, problems, model, at: new Date().toISOString() };
    }
    return { recipe: null, problems, model, at: new Date().toISOString() };
}

// --- output ---
const csvCell = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function writeOutputs(foods: Food[], cache: Record<string, CacheEntry>) {
    const today = new Date().toISOString().slice(0, 10);
    const models = [...new Set(Object.values(cache).map((c) => c.model))].join(", ");
    const rows: string[] = [];
    const review: string[] = [["Food", "Food type", "Serving", "kcal", "Recipe name", "Jain-friendly", "Needs review", "Ingredients", "Steps", "Tips"].join(",")];
    let included = 0, jain = 0, flagged = 0;

    for (const food of foods) {
        const entry = cache[food.Name.toLowerCase()];
        const recipe = entry?.recipe ?? null;
        const notes: string[] = [];
        if (!entry) notes.push("not generated yet");
        else if (!recipe) notes.push(entry.error ? `no recipe: ${entry.error}` : `left out: ${entry.problems.join("; ")}`);

        let jainFriendly = false;
        if (recipe) {
            const why = jainProblems(food, recipe);
            jainFriendly = recipe.aiJainFriendly && why.length === 0;
            if (recipe.aiJainFriendly && why.length) notes.push(`AI said Jain but it has ${why.join(", ")}`);
            included++;
            if (jainFriendly) jain++;
            rows.push(JSON.stringify({
                food: food.Name,
                recipeName: recipe.recipeName,
                prepMinutes: recipe.prepMinutes,
                cookMinutes: recipe.cookMinutes,
                ingredients: recipe.ingredients,
                steps: recipe.steps,
                tips: recipe.tips,
                jainFriendly,
            }));
        }
        if (notes.length) flagged++;
        review.push([
            food.Name, food.FoodType, food.ServingSize, Math.round(Number(food.CaloriesPerServing) || 0),
            recipe?.recipeName, recipe ? (jainFriendly ? "yes" : "no") : "", notes.join(" | "),
            recipe?.ingredients.map((i) => `${i.amount} ${i.item}`.trim()).join("; "),
            recipe?.steps.map((s, i) => `${i + 1}. ${s}`).join(" "),
            recipe?.tips,
        ].map(csvCell).join(","));
    }

    const file = `/**
 * Recipes for the master food list (DietFoodItems with no organization), shown to patients when they
 * open a food in their diet plan.
 *
 * GENERATED FILE by scratch/generate-food-recipes.ts on ${today} with ${models || model}.
 * AI-drafted: each recipe was written by an AI model from the food's name, serving size and
 * nutrition, then checked automatically (food type kept; Jain only when the AI and the ingredient
 * check agree). Review before relying on it. To correct a recipe, edit it here: the backend copies
 * changes into DietFoodRecipes at startup.
 *
 * ${included} recipes for ${foods.length} foods; ${jain} Jain-friendly.
 */

export interface FoodRecipeSeed {
    /** DietFoodItems.Name of the global food (names are unique among global foods). */
    food: string;
    recipeName: string;
    prepMinutes: number | null;
    cookMinutes: number | null;
    ingredients: { item: string; amount: string }[];
    steps: string[];
    tips: string | null;
    /** Vegetarian with no onion, garlic, potato or other root vegetables, mushroom, honey or egg. */
    jainFriendly: boolean;
}

export const FOOD_RECIPES_SOURCE = "ai-seed";

export const foodRecipes: FoodRecipeSeed[] = [
${rows.map((r) => `    ${r},`).join("\n")}
];
`;
    fs.writeFileSync(OUT_FILE, file);
    fs.mkdirSync(path.dirname(reviewFile), { recursive: true });
    fs.writeFileSync(reviewFile, "\uFEFF" + review.join("\r\n") + "\r\n");
    console.log(`[Recipes] ${included}/${foods.length} recipes, ${jain} Jain-friendly, ${flagged} to review.`);
    console.log(`[Recipes] Wrote ${OUT_FILE}`);
    console.log(`[Recipes] Review sheet: ${reviewFile}`);
}

// --- run ---
const run = async () => {
    if (!apiKey) throw new Error("No GEMINI_API_KEY. Pass --key-file <env file> or set it in the environment.");
    await AppDataSource.initialize();
    const foods: Food[] = await AppDataSource.query(
        `SELECT Id, Name, Category, FoodType, ServingSize, CaloriesPerServing, ProteinG, CarbsG, FatG, FiberG
         FROM DietFoodItems WHERE OrganizationId IS NULL AND IsActive = 1 ORDER BY Name`
    );
    await AppDataSource.destroy();
    console.log(`[Recipes] ${foods.length} global foods. Model ${model}.`);

    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const cache: Record<string, CacheEntry> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
    const todo = foods
        .filter((f) => (only.length ? only.includes(f.Name.toLowerCase()) : !cache[f.Name.toLowerCase()]?.recipe))
        .slice(0, limit);
    console.log(`[Recipes] Asking for ${todo.length} foods.`);

    let done = 0;
    const save = () => fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
    const queue = [...todo];
    const worker = async () => {
        for (let food = queue.shift(); food; food = queue.shift()) {
            const entry = await recipeFor(food);
            cache[food.Name.toLowerCase()] = entry;
            done++;
            if (!entry.recipe) console.log(`[Recipes] ${food.Name}: ${entry.error || entry.problems.join("; ")}`);
            if (done % 20 === 0) {
                save();
                console.log(`[Recipes] ${done}/${todo.length}`);
            }
        }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    save();
    writeOutputs(foods, cache);
};

run().catch((err) => {
    console.error("[Recipes] Failed:", err?.message || err);
    process.exit(1);
});
