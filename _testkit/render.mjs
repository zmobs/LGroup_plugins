import { clone } from './harness.mjs';

export function walkTree(node, visitor) {
  if (!node || typeof node !== 'object') {
    return;
  }
  visitor(node);
  for (const child of node.children || []) {
    walkTree(child, visitor);
  }
}

export function findNodes(root, predicate) {
  const result = [];
  walkTree(root, (node) => {
    if (predicate(node)) {
      result.push(node);
    }
  });
  return result;
}

export function findNode(root, predicate) {
  return findNodes(root, predicate)[0] || null;
}

export function findByType(root, type) {
  return findNodes(root, (node) => node.type === type);
}

export function findByTestKey(root, testKey) {
  return findNode(root, (node) => node.testKey === testKey);
}

export function findByText(root, text) {
  return findNode(
    root,
    (node) => node.text === text || node.label === text,
  );
}

export function collectActionIds(root) {
  const ids = new Set();
  walkTree(root, (node) => {
    for (const key of ['onTap', 'onLongPress', 'onChange']) {
      const ref = node[key];
      if (ref && typeof ref === 'object' && typeof ref.action === 'string') {
        ids.add(ref.action);
      }
    }
    if (node.source && typeof node.source.action === 'string') {
      ids.add(node.source.action);
    }
  });
  return [...ids].sort();
}

export function assertNoActions(root, forbidden) {
  const ids = collectActionIds(root);
  const blocked = ids.filter((id) => forbidden.includes(id));
  if (blocked.length) {
    throw new Error(`页面仍引用已禁用动作：${blocked.join(', ')}`);
  }
}

export function sanitizeTree(root) {
  return clone(root);
}
