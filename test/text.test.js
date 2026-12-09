import assert from 'node:assert/strict'
import test from 'node:test'
import { argumentsText, clip, similarity, tokenize } from '../lib/text.js'

test('tokenize drops stopwords and keeps task words', () => {
  const tokens = tokenize('Please optimize the performance of the home page')
  assert.ok(tokens.has('optimize'))
  assert.ok(tokens.has('performance'))
  assert.ok(tokens.has('home'))
  assert.ok(!tokens.has('the'))
  assert.ok(!tokens.has('please'))
})

test('tokenize uses bigrams for Chinese text', () => {
  const tokens = tokenize('优化首页首屏加载速度')
  assert.ok(tokens.has('优化'))
  assert.ok(tokens.has('首页'))
  assert.ok(tokens.has('加载'))
  assert.ok(!tokens.has('的'))
})

test('similarity ranks related goals above unrelated ones', () => {
  const query = 'improve home page loading performance'
  const close = similarity(query, 'make the home page load faster')
  const related = similarity(query, 'optimize list rendering performance')
  const unrelated = similarity(query, 'delete the migrations directory')
  assert.ok(close > unrelated)
  assert.ok(related > unrelated)
  assert.equal(similarity('', 'anything'), 0)
})

test('similarity finds a repeated Chinese instruction', () => {
  assert.ok(similarity('把首页加载速度优化到两秒内', '优化首页加载速度，目标两秒') > 0.4)
  assert.ok(similarity('把首页加载速度优化到两秒内', '删除迁移目录') < 0.2)
})

test('argumentsText collects string values from nested arguments', () => {
  const text = argumentsText({ command: 'rm -rf build', options: { paths: ['a', 'b'], force: true } })
  assert.match(text, /rm -rf build/)
  assert.match(text, /a/)
  assert.match(text, /b/)
})

test('argumentsText tolerates cycles and deep nesting', () => {
  const cyclic = { name: 'x' }
  cyclic.self = cyclic
  const text = argumentsText(cyclic)
  assert.equal(typeof text, 'string')
  assert.match(text, /x/)
})

test('clip bounds and collapses whitespace', () => {
  assert.equal(clip('  a \n b  ', 100), 'a b')
  assert.equal(clip('abcdef', 4), 'abc…')
})
