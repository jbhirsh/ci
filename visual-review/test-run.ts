// What the unit and integration tests of run share.

/** GraphQL's answer for PR 5, by its owner, as gh prints it. */
export const PULL = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        author: { login: 'jbhirsh', __typename: 'User' },
        headRefName: 'claude/x',
        body: '- [ ] **You:** Screens approved',
        state: 'OPEN',
        autoMergeRequest: null,
        timelineItems: { nodes: [] },
      },
    },
  },
});

export const PR5 = '{"kind":"pr","number":5,"run":1}';

export const HEAD = 'a'.repeat(40);

export const REPO = 'jbhirsh/app';
