/* eslint-disable @typescript-eslint/no-var-requires */
/** Thin shell over src/ops/roomRank that stages Screeps constants for offline callers. */
Object.assign(global, require("@screeps/common/lib/constants"));

export { Catch, Land, Ranked, catches, near, rankRooms } from "../../src/ops/roomRank";
