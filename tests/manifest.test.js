import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const RANGE = manifest.engines.dsh

/* ---------------------------------------------------------------- semver */

/** Parse `1.2.3-rc.1` into a comparable tuple. */
function parse(version) {
  const [main, pre] = version.split('-', 2)
  const [major, minor, patch] = main.split('.').map(Number)
  return { major, minor, patch, pre: pre === undefined ? [] : pre.split('.') }
}

function compare(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  /* A version without a prerelease outranks the same tuple with one. */
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const left = a.pre[index]
    const right = b.pre[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric && Number(left) !== Number(right)) return Number(left) < Number(right) ? -1 : 1
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}

/**
 * Evaluate one `>=a <b` comparator clause.
 *
 * Only the two comparator forms this manifest uses are supported; the test
 * asserts the range is written that way, so this stays a 30-line reader rather
 * than a dependency.
 */
function satisfiesClause(version, clause) {
  const bounds = [...clause.matchAll(/(>=|<)\s*([0-9][0-9A-Za-z.-]*)/g)]
  assert.ok(bounds.length > 0, `unsupported clause: ${clause}`)
  assert.equal(bounds.map(match => match[1]).length, clause.match(/>=|</g).length, `unsupported clause: ${clause}`)
  const target = parse(version)
  for (const [, operator, raw] of bounds) {
    const bound = parse(raw)
    const order = compare(target, bound)
    if (operator === '>=' && order < 0) return false
    if (operator === '<' && order >= 0) return false
  }
  return true
}

/** `semver.satisfies` for the comparator set, including its prerelease rule. */
function satisfies(version, range, { includePrerelease = false } = {}) {
  const clauses = range.split('||').map(part => part.trim()).filter(Boolean)
  const target = parse(version)
  const admitted = clauses.some(clause => satisfiesClause(version, clause))
  if (!admitted) return false
  if (target.pre.length === 0) return true
  if (includePrerelease) return true
  /* Plain semver only admits a pre-release when a comparator names its tuple. */
  return clauses.some(clause => [...clause.matchAll(/(>=|<)\s*([0-9][0-9A-Za-z.-]*)/g)]
    .some(([, , raw]) => {
      const bound = parse(raw)
      return bound.pre.length > 0 && bound.major === target.major && bound.minor === target.minor && bound.patch === target.patch
    }))
}

/* ------------------------------------------------------------------ tests */

test('the dsh range admits 0.3 pre-releases under both semver modes', () => {
  /* DSH checks with { includePrerelease: true }; a package manager does not. */
  assert.equal(satisfies('0.3.0-rc.1', RANGE), true, '0.3.0-rc.1 must satisfy plain semver too')
  assert.equal(satisfies('0.3.0-rc.1', RANGE, { includePrerelease: true }), true)
  assert.equal(satisfies('0.2.2-rc.5', RANGE), true)
  assert.equal(satisfies('0.3.0', RANGE), true)
  assert.equal(satisfies('0.3.1', RANGE), true)
  assert.equal(satisfies('0.2.0', RANGE), false, 'older hosts fall outside')
})

test('the dsh range admits 0.4 pre-releases and stops before 0.5', () => {
  for (const version of ['0.4.0-0', '0.4.0-beta.1', '0.4.0-rc.1', '0.4.0', '0.4.3']) {
    assert.equal(satisfies(version, RANGE), true, `${version} must satisfy plain semver`)
    assert.equal(satisfies(version, RANGE, { includePrerelease: true }), true, `${version} must satisfy with pre-releases`)
  }
  for (const version of ['0.5.0-0', '0.5.0-rc.1', '0.5.0', '1.0.0']) {
    assert.equal(satisfies(version, RANGE), false, `${version} must be excluded`)
    assert.equal(satisfies(version, RANGE, { includePrerelease: true }), false, `${version} must be excluded with pre-releases`)
  }
})

test('every dsh peer carries the same range as engines.dsh', () => {
  for (const [name, peer] of Object.entries(manifest.peerDependencies)) {
    if (!name.startsWith('@deepseek-ai/dsh-')) continue
    assert.equal(peer, RANGE, `${name} must use the same range as engines.dsh`)
  }
})

test('cordis stays inside the 4.x line the host vendors', () => {
  const cordis = manifest.peerDependencies['@deepseek-ai/cordis']
  assert.equal(satisfies('4.1.0', cordis), true)
  assert.equal(satisfies('4.2.0', cordis), true)
  assert.equal(satisfies('5.0.0', cordis), false)
})
