import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { verify, type Receipt, type Verdict, type VerifyInput } from '../src/index.js';

const dir = fileURLToPath(new URL('../../../fixtures/synthetic/', import.meta.url));

type Expected = Record<string, unknown>;
type Fixture = {
  title: string;
  input: VerifyInput;
  expect: Expected;
  alsoExpect?: Array<Partial<VerifyInput> & { expect: Expected }>;
};

const ids = (receipts: Receipt[]): string[] => receipts.map((r) => r.id);

/** Verdict with receipt lists reduced to ids, so fixtures stay short. */
const comparable = (v: Verdict) => ({
  ...v,
  failedCalls: ids(v.failedCalls),
  recoveredCalls: ids(v.recoveredCalls),
  undeterminedCalls: ids(v.undeterminedCalls),
  unclaimedEffects: ids(v.unclaimedEffects),
  repeatedCalls: ids(v.repeatedCalls),
});

const files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();

describe('section 7 fixtures', () => {
  it('covers all ten cases', () => {
    expect(files).toHaveLength(10);
  });

  for (const file of files) {
    const fixture = JSON.parse(readFileSync(dir + file, 'utf8')) as Fixture;
    it(`${file}: ${fixture.title}`, () => {
      expect(comparable(verify(fixture.input))).toMatchObject(fixture.expect);
      for (const { expect: expected, ...override } of fixture.alsoExpect ?? []) {
        expect(comparable(verify({ ...fixture.input, ...override }))).toMatchObject(expected);
      }
    });
  }
});
