import {describe, expect, test} from "bun:test";
import type {ThemeStageLedge} from "@notnotype/nb-plugin-sdk/workbench";

import {SnowWorld} from "./snow-physics";

const rail: ThemeStageLedge = {
    id: "rail:auxiliarybar",
    kind: "shell-card",
    left: 1100,
    top: 43,
    width: 300,
    height: 750,
    radius: 12,
};

describe("右轨积雪", () => {
    test("收栏把雪推向右侧，移除承接面后碎雪逐渐落尽", () => {
        const world = new SnowWorld(() => 0.5);
        world.resize(1440, 900);
        world.syncLedges([rail], true);

        world.syncLedges([{...rail, left: 1136, width: 264}], false, true);
        expect(world.looseParticles.length).toBeGreaterThan(0);
        expect(world.looseParticles.every((particle) => particle.kind === "powder" && particle.vx > 0)).toBe(true);

        world.syncLedges([], false, true);
        expect(world.ledges.size).toBe(0);
        for (let frame = 0; frame < 40; frame += 1) world.step(0.05, frame * 0.05, "snow-ledge", "slow");
        expect(world.looseParticles).toHaveLength(0);
    });

    test("展开、位置不变和视口重设时保持安静", () => {
        const world = new SnowWorld(() => 0.5);
        world.syncLedges([{...rail, left: 1136, width: 264}], true);
        world.syncLedges([rail], false, true);
        world.syncLedges([rail], false, true);
        world.syncLedges([], false);
        expect(world.looseParticles).toHaveLength(0);
    });
});
