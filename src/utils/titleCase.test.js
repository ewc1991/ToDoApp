import { describe, it, expect } from 'vitest';
import { toTitleCase, titleCaseNote } from './titleCase.js';

describe('toTitleCase', () => {
  it('capitalises each word and keeps small words lowercase', () => {
    expect(toTitleCase('call mom and dad about the trip')).toBe('Call Mom and Dad About the Trip');
  });

  it('always capitalises the first and last word', () => {
    expect(toTitleCase('the end of it')).toBe('The End of It');
    expect(toTitleCase('log in')).toBe('Log In');
  });

  it('lowercases a capitalised small word in the middle', () => {
    expect(toTitleCase('Read The Book Of Job')).toBe('Read the Book of Job');
  });

  it('starts a new phrase after a colon or dash', () => {
    expect(toTitleCase('trip: the plan')).toBe('Trip: The Plan');
    expect(toTitleCase('work - a summary')).toBe('Work - A Summary');
  });

  it('never strips capitals the user typed', () => {
    expect(toTitleCase('buy iPhone in NYC')).toBe('Buy iPhone in NYC');
    expect(toTitleCase("lunch at McDonald's")).toBe("Lunch at McDonald's");
    expect(toTitleCase('fix it OR ELSE')).toBe('Fix It OR ELSE');
  });

  it('handles hyphens, apostrophes, numbers and punctuation', () => {
    expect(toTitleCase('follow-up with sam')).toBe('Follow-Up With Sam');
    expect(toTitleCase("don't forget")).toBe("Don't Forget");
    expect(toTitleCase('gym at 3pm')).toBe('Gym at 3pm');
    expect(toTitleCase('wifi sunshine42 code k7x2-mq9p-abcd')).toBe('Wifi sunshine42 Code k7x2-mq9p-abcd');
    expect(toTitleCase('top-10 list')).toBe('Top-10 List');
    expect(toTitleCase('pick up "the parcel"')).toBe('Pick Up "the Parcel"');
    expect(toTitleCase('(optional) water plants')).toBe('(Optional) Water Plants');
  });

  it('leaves links, emails and file names alone', () => {
    expect(toTitleCase('email bob@example.com today')).toBe('Email bob@example.com Today');
    expect(toTitleCase('check example.com and notes.txt')).toBe('Check example.com and notes.txt');
    expect(toTitleCase('see https://x.io/a')).toBe('See https://x.io/a');
  });

  it('keeps spacing and non-English letters', () => {
    expect(toTitleCase('  café  au lait ')).toBe('  Café  Au Lait ');
  });

  it('gives the same result when run twice', () => {
    for (const s of ['Read The Book Of Job', 'trip: the plan', 'follow-up with sam', 'buy iPhone in NYC']) {
      expect(toTitleCase(toTitleCase(s))).toBe(toTitleCase(s));
    }
  });

  it('passes empty values through', () => {
    expect(toTitleCase('')).toBe('');
    expect(toTitleCase(null)).toBe(null);
  });
});

describe('titleCaseNote', () => {
  it('converts only the first line', () => {
    expect(titleCaseNote('grocery list\nmilk and eggs\nbread')).toBe('Grocery List\nmilk and eggs\nbread');
  });

  it('converts a one-line note', () => {
    expect(titleCaseNote('call the dentist')).toBe('Call the Dentist');
  });

  it('leaves a long first line alone, since it is a paragraph', () => {
    const long = 'so i was thinking that we should probably '.repeat(4).trim();
    expect(titleCaseNote(long)).toBe(long);
  });
});

describe('a capital A on its own', () => {
  it('is kept, since it is usually a name', () => {
    expect(toTitleCase('vitamin A test')).toBe('Vitamin A Test')
    expect(toTitleCase('buy a car')).toBe('Buy a Car')
  })
})
