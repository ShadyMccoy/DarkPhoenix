import { expect } from "chai";
import {
  FLOW_INF,
  FlowFieldOptions,
  bestQuadStep,
  buildBreachField,
  buildRangedField,
  buildRetreatField,
  buildTileCostMap,
  buildTowerDpsMap,
  dilateCosts2x2,
  towerAttackPower
} from "../../src/ops/flowField";

function makeTerrain(fill = 0): Uint8Array {
  const arr = new Uint8Array(2500);
  if (fill !== 0) arr.fill(fill);
  for (let i = 0; i < 50; i++) {
    arr[i] = 1;
    arr[49 * 50 + i] = 1;
    arr[i * 50] = 1;
    arr[i * 50 + 49] = 1;
  }
  return arr;
}

describe("flowField — shared room flow fields", () => {
  it("computes exact Screeps tower falloff and additive DPS map", () => {
    expect(towerAttackPower(1)).to.equal(600);
    expect(towerAttackPower(5)).to.equal(600);
    expect(towerAttackPower(20)).to.equal(150);
    expect(towerAttackPower(35)).to.equal(150);
    const mid = towerAttackPower(10);
    expect(mid).to.equal(450);

    const dps = buildTowerDpsMap([
      { x: 25, y: 25 },
      { x: 26, y: 25 }
    ]);
    expect(dps[25 * 50 + 25]).to.equal(1200);
    expect(dps[5 * 50 + 5]).to.equal(300);
  });

  it("weights terrain, roads over swamp, walls with hysteresis, and 2x2 dilation", () => {
    const terrain = makeTerrain(0);
    terrain[10 * 50 + 10] = 2;
    terrain[10 * 50 + 11] = 2;
    terrain[15 * 50 + 15] = 1;

    const opts: FlowFieldOptions = {
      terrain,
      roads: [{ x: 11, y: 10 }],
      walls: [
        { x: 20, y: 20, hits: 120000 },
        { x: 20, y: 21, hits: 120000, underAttack: true }
      ],
      dismantleDps: 12000,
      breachDiscount: 0.5,
      exitPushDepth: 0
    };
    const tileCosts = buildTileCostMap(opts);
    expect(tileCosts[10 * 50 + 10]).to.equal(5);
    expect(tileCosts[10 * 50 + 11]).to.equal(1);
    expect(tileCosts[15 * 50 + 15]).to.equal(FLOW_INF);
    expect(tileCosts[20 * 50 + 20]).to.equal(1 + 10);
    expect(tileCosts[21 * 50 + 20]).to.equal(1 + 5);

    const quadCosts = dilateCosts2x2(tileCosts);
    expect(quadCosts[10 * 50 + 10]).to.equal(5);
    expect(quadCosts[14 * 50 + 14]).to.equal(FLOW_INF);
    expect(quadCosts[49 * 50 + 10]).to.equal(FLOW_INF);
    expect(quadCosts[10 * 50 + 49]).to.equal(FLOW_INF);
  });

  it("routes 2x2 quads around 1-tile snags instead of accordioning when a 2x2 path exists", () => {
    const terrain = makeTerrain(0);
    terrain[20 * 50 + 20] = 1;
    const field = buildBreachField(
      { terrain, exitPushDepth: 0 },
      [{ x: 30, y: 20 }]
    );
    expect(field.quadDist[20 * 50 + 15]).to.be.lessThan(FLOW_INF);
    expect(field.accordionAt[20 * 50 + 15]).to.equal(0);

    let ax = 15;
    let ay = 19;
    for (let step = 0; step < 25; step++) {
      expect(field.accordionAt[ay * 50 + ax]).to.equal(0);
      const next = bestQuadStep(field, ax, ay);
      if (!next || (next.dx === 0 && next.dy === 0)) break;
      ax += next.dx;
      ay += next.dy;
      const touchesSnag =
        (ax === 20 || ax + 1 === 20) && (ay === 20 || ay + 1 === 20);
      expect(touchesSnag).to.equal(false);
    }
    expect(Math.max(Math.abs(ax - 29), Math.abs(ay - 19))).to.be.at.most(2);
  });

  it("picks the lowest-HP multi-layer breach sector and commands wall target + facing", () => {
    const terrain = makeTerrain(0);
    const walls = [];
    for (let y = 10; y <= 30; y++) {
      if (y < 10 || y > 30) continue;
      terrain[y * 50 + 20] = 0;
    }
    for (let x = 1; x < 49; x++) {
      if (x !== 25) {
        terrain[10 * 50 + x] = 1;
        terrain[30 * 50 + x] = 1;
      }
    }
    terrain[10 * 50 + 25] = 1;
    terrain[30 * 50 + 25] = 1;
    for (let y = 11; y <= 29; y++) {
      const hits = y === 15 || y === 16 ? 24000 : 6000000;
      walls.push({ x: 25, y, hits });
    }

    const field = buildBreachField(
      { terrain, walls, dismantleDps: 12000, exitPushDepth: 0 },
      [{ x: 35, y: 20 }]
    );

    let ax = 18;
    let ay = 22;
    for (let i = 0; i < 15; i++) {
      const step = bestQuadStep(field, ax, ay);
      if (!step || step.blockedByWall) break;
      ax += step.dx;
      ay += step.dy;
    }
    expect(ax).to.equal(23);
    expect(ay).to.equal(15);
    const contact = bestQuadStep(field, ax, ay);
    expect(contact).to.not.equal(null);
    expect(contact!.blockedByWall).to.equal(true);
    expect(contact!.facing).to.equal(3);
    expect(contact!.wallTargets.length).to.be.greaterThan(0);
    expect(contact!.wallTargets[0].x).to.equal(25);
  });

  it("couples 2x2 routing up to a 1-tile choke mouth and signals accordion transition there", () => {
    const terrain = makeTerrain(0);
    for (let y = 1; y < 49; y++) {
      terrain[y * 50 + 24] = 1;
      terrain[y * 50 + 25] = 1;
    }
    terrain[20 * 50 + 24] = 0;
    terrain[20 * 50 + 25] = 0;

    const field = buildBreachField(
      { terrain, exitPushDepth: 0 },
      [{ x: 35, y: 20 }]
    );

    expect(field.quadDist[12 * 50 + 10]).to.be.lessThan(FLOW_INF);
    expect(field.accordionAt[12 * 50 + 10]).to.equal(0);

    let ax = 10;
    let ay = 12;
    let hitAccordionMouth = false;
    for (let i = 0; i < 30; i++) {
      if (field.accordionAt[ay * 50 + ax] === 1) {
        hitAccordionMouth = true;
        break;
      }
      const step = bestQuadStep(field, ax, ay);
      if (!step || (step.dx === 0 && step.dy === 0)) break;
      ax += step.dx;
      ay += step.dy;
    }
    expect(hitAccordionMouth).to.equal(true);
    expect(ax).to.equal(22);
    expect(ay >= 18 && ay <= 21).to.equal(true);
    expect(field.singleDist[20 * 50 + 24]).to.be.lessThan(field.singleDist[20 * 50 + 23]);
  });

  it("builds rangedField at range 2-3 and retreatField away from towers", () => {
    const terrain = makeTerrain(0);
    const ranged = buildRangedField(
      {
        terrain,
        towers: [{ x: 40, y: 40 }],
        enemyMelee: [{ x: 25, y: 25 }],
        exitPushDepth: 0
      },
      [{ x: 25, y: 25 }]
    );
    expect(ranged.singleDist[25 * 50 + 22]).to.be.lessThan(ranged.singleDist[25 * 50 + 24]);
    expect(ranged.singleDist[25 * 50 + 22]).to.be.lessThan(ranged.singleDist[25 * 50 + 18]);

    const retreat = buildRetreatField(
      {
        terrain,
        towers: [{ x: 25, y: 10 }],
        walls: [{ x: 15, y: 25, hits: 50000 }]
      },
      [
        { x: 2, y: 10 },
        { x: 2, y: 40 }
      ]
    );
    expect(retreat.quadDist[25 * 50 + 20]).to.be.lessThan(FLOW_INF);
    expect(retreat.tileCosts[25 * 50 + 15]).to.equal(FLOW_INF);
    expect(retreat.quadDist[35 * 50 + 25]).to.be.lessThan(retreat.quadDist[12 * 50 + 25]);
  });

  it("stays locked 2x2 against destructible walls under tower fire but accordions through natural rock chokes", () => {
    const destructibleTerrain = makeTerrain(0);
    const walls = [];
    for (let y = 1; y < 49; y++) {
      if (y !== 20) walls.push({ x: 25, y, hits: 140000 });
    }
    const wallField = buildBreachField(
      {
        terrain: destructibleTerrain,
        walls,
        towers: [{ x: 30, y: 20 }],
        exitPushDepth: 0
      },
      [{ x: 35, y: 20 }]
    );
    expect(wallField.accordionAt[19 * 50 + 23]).to.equal(0);
    expect(wallField.accordionAt[20 * 50 + 23]).to.equal(0);

    const canyonTerrain = makeTerrain(0);
    for (let y = 1; y < 49; y++) {
      if (y !== 20) {
        canyonTerrain[y * 50 + 24] = 1;
        canyonTerrain[y * 50 + 25] = 1;
      }
    }
    const canyonField = buildBreachField(
      {
        terrain: canyonTerrain,
        towers: [{ x: 30, y: 12 }],
        exitPushDepth: 0
      },
      [{ x: 35, y: 20 }]
    );
    expect(canyonField.quadDist[12 * 50 + 10]).to.be.lessThan(FLOW_INF);
    expect(canyonField.accordionAt[20 * 50 + 22]).to.equal(1);
  });
});
