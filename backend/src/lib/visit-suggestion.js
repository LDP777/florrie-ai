// Use the recorded state. A pending form alone says nothing about a patch test.
export function visitSuggestion(name, { patch, forms = [], missing_template }) {
  const reviewForm = forms.some((f) => f.review_required);
  const pending = forms.some((f) => f.status === 'pending');
  const test = patch?.state;
  const checks = [];
  if (test === 'review')
    checks.push([`Review ${name}’s test result`, 'Read the previous result before treatment.']);
  if (reviewForm) checks.push([`Read ${name}’s answers`, 'A consultation needs your review.']);
  if (test === 'timing_review')
    checks.push([`Check ${name}’s test timing`, 'Check the time between the test and treatment.']);
  if (test === 'needed' || test === 'check_record')
    checks.push([`Check ${name}’s patch test`, 'Check for an earlier test result.']);
  if (missing_template) checks.push([`Check ${name}’s form`, 'A treatment needs a form template.']);
  if (pending) checks.push([`Waiting for ${name}’s form`, 'A consultation form is still outstanding.']);
  if (test === 'booked') checks.push([`${name}’s test is booked`, 'The patch test is already booked.']);
  if (test === 'waiting')
    checks.push([`${name}’s test is pending`, 'The patch test is in its waiting period.']);
  return {
    headline: checks[0]?.[0] || `Check ${name}’s visit`,
    detail: checks.map(([, detail]) => detail).join(' ') || 'Check the appointment details.',
    reviewForm,
  };
}
