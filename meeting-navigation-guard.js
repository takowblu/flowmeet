(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FlowmeetMeetingNavigationGuard = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  async function allowLiveMeetingNavigation({ meetingId, status, destinationHash, confirmLeave, finish, isSaved }) {
    if (status !== 'live' || destinationHash === `#meeting/${meetingId}`) return true;
    if (typeof confirmLeave !== 'function' || !confirmLeave()) return false;
    try {
      await finish();
      return typeof isSaved === 'function' && Boolean(isSaved());
    } catch {
      return false;
    }
  }

  return { allowLiveMeetingNavigation };
});
