import { describe, expect, it } from 'vitest';
import { testApp } from '../review/testApp.ts';
import { appFacts } from './commands.ts';

describe('appFacts, make targets', () => {
  it('reads a target at the start of a line, with spaces before its colon, and not one in a recipe', () => {
    const root = testApp({
      Makefile: 'check:\n\t@echo note: hi\nspaced : dep\n  indented: x\nassigned := 1\nname.v-2_x:\n',
    });
    expect([...appFacts(root).makeTargets].sort()).toEqual(['check', 'name.v-2_x', 'spaced']);
  });
});
