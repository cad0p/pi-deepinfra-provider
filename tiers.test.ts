import assert from "node:assert/strict";
import { test } from "node:test";

import { TIERS, hasTierSuffix, tierModelId, tierModelName, tiersFor, tiersFromTags } from "./tiers.ts";

const ID = "deepseek-ai/DeepSeek-V4.1-Flash-1017";

test("every tier DeepInfra can offer, default first", () => {
	assert.deepEqual([...TIERS], ["default", "flex", "priority"]);
});

test("the bare id is the default tier, others are suffixed siblings", () => {
	assert.equal(tierModelId(ID, "default"), ID);
	assert.equal(tierModelId(ID, "flex"), `${ID}-flex`);
	assert.equal(tierModelId(ID, "priority"), `${ID}-priority`);
});

test("names are labelled for non-default tiers only", () => {
	assert.equal(tierModelName("DeepSeek V4.1 Flash", "default"), "DeepSeek V4.1 Flash");
	assert.equal(tierModelName("DeepSeek V4.1 Flash", "flex"), "DeepSeek V4.1 Flash (flex)");
	assert.equal(tierModelName("DeepSeek V4.1 Flash", "priority"), "DeepSeek V4.1 Flash (priority)");
});

test("an already-suffixed catalog id is not suffixed again", () => {
	for (const id of [`${ID}-flex`, `${ID}-priority`]) {
		assert.equal(hasTierSuffix(id), true);
		assert.deepEqual([...tiersFor(id)], ["default"], `${id} must not fan out`);
	}
	assert.equal(hasTierSuffix(ID), false);
	assert.deepEqual([...tiersFor(ID, ["flex", "priority"])], ["default", "flex", "priority"]);
	assert.deepEqual([...tiersFor(ID, ["flex"])], ["default", "flex"]);
});

test("model ids stay unique across tiers", () => {
	const ids = TIERS.map((tier) => tierModelId(ID, tier));
	assert.equal(new Set(ids).size, ids.length);
});

test("tiers come from the model's catalog tags", () => {
	assert.deepEqual(tiersFromTags(["flex"]), ["default", "flex"]);
	assert.deepEqual(tiersFromTags(["priority"]), ["default", "priority"]);
	assert.deepEqual(tiersFromTags(["flex", "priority"]), ["default", "flex", "priority"]);
	// No tier tags, or no tags at all: DeepInfra serves every tier at the
	// default price, so only the default entry is honest.
	assert.deepEqual(tiersFromTags([]), ["default"]);
	assert.deepEqual(tiersFromTags(undefined), ["default"]);
	assert.deepEqual(tiersFromTags(["chat", "tools", "reasoning"]), ["default"]);
});

test("tiersFor honours tags, and a pre-suffixed id stays a single entry", () => {
	assert.deepEqual(tiersFor("deepseek-ai/DeepSeek-V4.1-Flash-1017", ["flex", "priority"]), [
		"default",
		"flex",
		"priority",
	]);
	assert.deepEqual(tiersFor("meta-llama/Llama-3.3-70B-Instruct", []), ["default"]);
	assert.deepEqual(tiersFor("deepseek-ai/DeepSeek-V4.1-Flash-1017-flex", ["flex", "priority"]), ["default"]);
	assert.deepEqual(tiersFor("some/model-priority"), ["default"]);
});
