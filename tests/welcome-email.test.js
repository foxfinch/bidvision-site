// A stranger can post anything to the signup address. None of it may reach someone else's inbox.
const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./google-stand-ins');

const HOSTILE = [
  '<a href="https://evil.example/login">Your account is locked, sign in here</a>',
  '<img src=https://evil.example/x.png>',
  'https://evil.example/login',
  'evil.example',
  'there, your account is locked. Call 555-0100',
  'x'.repeat(5000),
  'one\n\ntwo',
];

test('typed text and links do not reach the welcome email', () => {
  for (const name of HOSTILE) {
    const w = load();
    w.signUp({ name });
    assert.equal(w.sent.length, 1);
    const all = w.sent[0].subject + w.sent[0].body + w.sent[0].html;
    for (const bad of ['evil', 'locked', '555', 'xxxxx', 'two']) {
      assert.ok(!all.includes(bad), `"${bad}" from ${JSON.stringify(name.slice(0, 40))} was mailed`);
    }
    assert.match(w.sent[0].body, /^Hey [\p{L}'’-]{1,20},\n/u);
  }
});

test('one signup mails one address only', () => {
  for (const email of [
    'a@example.com,b@example.com', 'a@example.com, b@example.com', 'a@example.com;b@example.com',
    'Some Words <a@example.com>', 'a@example.com\nBcc: b@example.com', '"a"@example.com', '123',
    'a@b@example.com', 'a..b@example.com', 'a.@example.com', '=a@example.com', '', null, 123, ['a@example.com', 'b@example.com'], {},
    'a'.repeat(300) + '@example.com',
  ]) {
    const w = load();
    const reply = w.signUp({ email });
    assert.equal(reply.success, false, `accepted ${JSON.stringify(email)}`);
    assert.equal(w.sent.length, 0);
    assert.equal(w.people().length, 0);
  }
});

test('ordinary people are greeted by first name', () => {
  for (const [name, greeting] of [
    ['Robin', 'Robin'], ['Robin Example', 'Robin'], ["D'Arcy Example", "D'Arcy"],
    ['Mary-Kate', 'Mary-Kate'], ['Zoë', 'Zoë'], ['J.R.', 'there'], [undefined, 'there'],
  ]) {
    const w = load();
    assert.equal(w.signUp({ name }).success, true);
    assert.ok(w.sent[0].body.startsWith(`Hey ${greeting},`));
    assert.ok(w.sent[0].html.includes(`<p>Hey ${greeting},</p>`));
  }
});

test('ordinary addresses are accepted', () => {
  for (const email of ['robin@example.com', 'robin.e+list@mail.example.co.uk', 'r_1@ex-ample.com', '_r@example.com']) {
    const w = load();
    assert.equal(w.signUp({ email }).success, true, email);
    assert.equal(w.sent[0].to, email);
  }
});
