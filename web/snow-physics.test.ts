import {describe, expect, test} from "bun:test";
import {SnowWorld} from "./snow-physics";
import type {SnowSurface} from "./snow-physics";

const right: SnowSurface = {
    id: "rail:auxiliarybar",
    kind: "shell-card",
    collapseSide: "right",
    left: 1100,
    top: 43,
    width: 300,
    height: 750,
    radius: 12,
};

const left: SnowSurface = {...right, id: "section:nbook.explorer", left: 55, collapseSide: "left"};

describe.each([
    ["左侧栏", left, {...left, width: 264}, -1],
    ["右侧轨", right, {...right, left: 1136, width: 264}, 1],
] as const)("%s积雪", (_region, open, narrow, direction) => {
    test("积雪从退回的边沿落下，承接面消失后碎雪逐渐落尽", () => {
        const world = new SnowWorld(() => 0.5);
        world.resize(1440, 900);
        world.syncLedges([open], true);

        world.syncLedges([narrow], false, true);
        expect(world.looseParticles.length).toBeGreaterThan(0);
        const edge = direction < 0 ? narrow.left + narrow.width : narrow.left;
        for (const particle of world.looseParticles) {
            expect(particle.kind).toBe("powder");
            expect(particle.vx * direction).toBeGreaterThan(0);
            expect(Math.abs(particle.x - edge)).toBeLessThan(4);
        }

        const beforeHide = world.looseParticles.length;
        world.syncLedges([], false, true);
        expect(world.looseParticles.length).toBeGreaterThan(beforeHide);
        expect(world.ledges.size).toBe(0);
        for (let frame = 0; frame < 40; frame += 1) world.step(0.05, frame * 0.05, "snow-ledge", "slow");
        expect(world.looseParticles).toHaveLength(0);
    });

    test("展开、位置不变和视口重设时保持安静", () => {
        const world = new SnowWorld(() => 0.5);
        world.syncLedges([narrow], true);
        world.syncLedges([open], false, true);
        world.syncLedges([open], false, true);
        world.syncLedges([], false);
        expect(world.looseParticles).toHaveLength(0);
    });

    test("收起一侧的雪被弹窗挡住时，另一端可见的雪不参与扬粉", () => {
        const visibleSpans = direction < 0 ? [{start: 0, end: 200}] : [{start: 100, end: 300}];
        const world = new SnowWorld(() => 0.5);
        world.syncLedges([{...open, visibleSpans}], true);
        world.syncLedges([narrow], false, true);
        expect(world.looseParticles).toHaveLength(0);
    });
});
