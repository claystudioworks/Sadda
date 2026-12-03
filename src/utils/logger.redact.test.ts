import { describe, expect, it } from 'bun:test';
import { redactUrl } from './logger';

describe('redactUrl', () => {
  it('drops query strings that may carry credentials', () => {
    expect(redactUrl('https://music.example.com/rest/stream?u=me&t=abc&s=salt&id=1')).toBe('https://music.example.com/rest/stream?…');
  });
  it('keeps plain URLs and handles empty input', () => {
    expect(redactUrl('http://127.0.0.1:4000/a.m4a')).toBe('http://127.0.0.1:4000/a.m4a');
    expect(redactUrl(null)).toBe('N/A');
  });
});
