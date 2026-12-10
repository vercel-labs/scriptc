/* A publishing workflow must not restore or save a cache. A workflow_dispatch
 * run on main with an unmerged ref saves its caches under main, so a publish
 * run could ship whatever that cache held. scripts/check-publishing-caches.mjs
 * walks the publishing workflows, the composite actions and the reusable
 * workflows they use, and fails on an ungated cache. */
import { expect, test } from "vitest";
import { checkPublishingCaches } from "../../scripts/check-publishing-caches.mjs";

test("publishing workflows never reach a cache", () => {
  expect(checkPublishingCaches()).toEqual([]);
});
