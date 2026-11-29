/**
 * FXMaster: Object and collection utilities.
 */

import { fxmCollectionValues } from "./foundry-public.js";

/**
 * Return whether a value is a plain record, including records with a null prototype.
 *
 * @param {*} value - Value to test.
 * @returns {boolean}
 */
export function isPlainObject(value) {
  const foundryImplementation = globalThis.foundry?.utils?.isPlainObject;
  if (typeof foundryImplementation === "function") return foundryImplementation(value);
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Return whether an object owns a property key.
 *
 * @param {*} value - Object-like value.
 * @param {string|number|symbol} key - Property key.
 * @returns {boolean}
 */
export function hasOwn(value, key) {
  return Object.hasOwn(value ?? {}, key);
}

/**
 * Normalize Foundry collections, arrays, and iterables into a plain array.
 *
 * @template T
 * @param {Iterable<T>|{contents?: T[], toArray?: Function, values?: Function}|T[]|null|undefined} collection - Collection-like value.
 * @returns {T[]}
 */
export function collectionValues(collection) {
  return fxmCollectionValues(collection);
}
