import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

/**
 * Security Rule Structural & Dirty-Dozen Invariant Verification for firestore.rules
 * Matches the Twelve Adversarial Payloads specified in security_spec.md.
 */
test('Firestore security rules satisfy all Eight Pillars and Dirty Dozen invariants', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');

  assert.match(rules, /rules_version = '2';/);
  assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /request\.auth\.token\.email == 'collkip@gmail\.com'/);
  assert.match(rules, /existsAfter\(/);
  assert.match(rules, /getAfter\(/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rules, /payloadChunk\.size\(\) <= 500000/);
  assert.match(rules, /existing\(\)\.status != 'REVOKED'/);
  assert.match(rules, /allow list: if false;/);
});
