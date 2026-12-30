export const submittedRequestText = (parts: {
  requestLabel: string;
  without: string;
  decisionAddendum: string;
  replaced: Array<number>;
}): string =>
  `Submitted as request ${parts.requestLabel} for the owner's decision: it waits in their Inbox until they decide or you replace it, and never expires. You do not wait for it: carry on with what you can do without ${parts.without}. The decision reaches you later as a message from the hub${parts.decisionAddendum}.${
    parts.replaced.length === 0
      ? ''
      : ` It replaced your earlier request ${parts.replaced.join(', ')}, which is no longer waiting.`
  }`;
