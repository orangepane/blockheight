"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const cm = require("../js/chainmath.js");

// Recorded from wormer.libbitcoin.net:8143 at tip 981,846.
const TIP = {
	height: 981846,
	hash: "0000000000000000000203bec3fd3981b49e17dcf13fa416637233d03f555b74",
	timestamp: 1798379504,
	bits: 386021594,
};
const H_981414 = { height: 981414, timestamp: 1798100618, bits: 386012937 };
const H_981726 = { height: 981726, timestamp: 1798314003, bits: 386012937 };
const H_981343 = { height: 981343, timestamp: 1798058752 };
const H_981791 = { height: 981791, bits: 386012937 };
const H_981792 = { height: 981792, timestamp: 1798348127, bits: 386021594 };
const NOW = 1798380156;

test("difficulty from bits", () => {
	assert.equal(cm.difficultyFromBits(386021594), 126670117964737.34);
	assert.equal(cm.difficultyFromBits(386012937), 134676186573113.92);
	assert.ok(Number.isNaN(cm.difficultyFromBits(0)));
	assert.ok(Number.isNaN(cm.difficultyFromBits(386021594 | 0x800000))); // sign bit
	assert.ok(Number.isNaN(cm.difficultyFromBits(23 << 24))); // zero mantissa
});

test("previous retarget from adjacent epoch bits", () => {
	const c = cm.bitsChange(386012937, 386021594);
	assert.ok(Math.abs(c - -5.9446802082) < 1e-9);
	// non-adjacent exponents are not a valid retarget
	assert.ok(Number.isNaN(cm.bitsChange(486604799, 386021594)));
});

test("hashrate over 432 and 120 block windows", () => {
	const r432 = cm.estimateHashrate(TIP, H_981414, 432);
	assert.ok(Math.abs(r432 - 889231606564559781888) / 889231606564559781888 < 1e-15);
	const r120 = cm.estimateHashrate(TIP, H_981726, 120);
	assert.ok(Math.abs(r120 - 1030845165174251847680) / 1030845165174251847680 < 1e-15);
	assert.ok(Number.isNaN(cm.estimateHashrate({ height: 0, timestamp: 1, bits: TIP.bits }, H_981414)));
	assert.ok(Number.isNaN(cm.estimateHashrate(TIP, { timestamp: TIP.timestamp, bits: TIP.bits })));
});

test("retarget estimate matches mempool.space at the same second", () => {
	const r = cm.estimateRetarget({
		tipHeight: TIP.height,
		tipTimestamp: TIP.timestamp,
		epochStartTimestamp: H_981792.timestamp,
		epochStartBits: H_981792.bits,
		prevEpochBits: H_981791.bits,
		quarterTimestamp: H_981343.timestamp,
		now: NOW,
	});
	assert.ok(Math.abs(r.change - -0.592233) < 1e-6, `change ${r.change}`);
	assert.equal(r.timeAvgMs, 593129);
	assert.equal(r.adjustedTimeAvgMs, 604774);
});

test("retarget edge cases", () => {
	// no quarter header and tip near epoch end: use the epoch's own timestamps
	const h = 2015;
	const r = cm.estimateRetarget({
		tipHeight: h,
		tipTimestamp: 1209600,
		epochStartTimestamp: 600,
		epochStartBits: TIP.bits,
		prevEpochBits: H_981791.bits,
		quarterTimestamp: null,
		now: 1209999,
	});
	assert.ok(Math.abs(r.change - (600 / ((1209600 - 600) / 2016) - 1) * 100) < 1e-9);

	// clamp at -75 / +300
	const fast = cm.estimateRetarget({
		tipHeight: 100,
		tipTimestamp: 100,
		epochStartTimestamp: 1,
		epochStartBits: TIP.bits,
		prevEpochBits: null,
		quarterTimestamp: null,
		now: 3600, // target reached in 1 hour: huge drop
	});
	assert.ok(fast.change <= 300);
	const slow = cm.estimateRetarget({
		tipHeight: 100,
		tipTimestamp: 100,
		epochStartTimestamp: 1,
		epochStartBits: TIP.bits,
		prevEpochBits: null,
		quarterTimestamp: null,
		now: 360000000,
	});
	assert.ok(slow.change >= -75);

	// non-positive span is skipped
	assert.equal(
		cm.estimateRetarget({
			tipHeight: 100,
			tipTimestamp: 100,
			epochStartTimestamp: 5000,
			epochStartBits: TIP.bits,
			prevEpochBits: null,
			quarterTimestamp: null,
			now: 5000,
		}),
		null
	);
});

test("supplySats", () => {
	assert.equal(cm.supplySats(0), 50 * 1e8);
	assert.equal(cm.supplySats(209999), 210000 * 50 * 1e8);
	assert.equal(cm.supplySats(210000), 210000 * 50 * 1e8 + 25 * 1e8);
	// height 840000: 4 full epochs of 210000 blocks at 50, 25, 12.5, 6.25 BTC
	const s840 = cm.supplySats(840000);
	assert.equal(s840, 210000 * (50 + 25 + 12.5 + 6.25) * 1e8 + 3.125 * 1e8);
	assert.ok(cm.supplySats(981846) < cm.CAP_SATS);
});
