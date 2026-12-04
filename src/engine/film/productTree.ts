/**
 * 有序矩阵积树（segment product tree）：在同一批波长上反复修改某一层厚度时，
 * 复用未改层段的有序乘积，避免每次都从 M1 顺序乘到 Mk。
 *
 * 严格纪律（题面）：
 * - 只在“同波长、同层序、同邻段”内复用；每个波长一棵独立的平衡二叉积树，
 *   节点值 = 左子段乘积 · 右子段乘积，顺序恒定，绝不靠交换矩阵重排省运算；
 * - 改一层：只重建该叶节点及其祖先（O(log k) 次矩阵乘法），其余子段乘积原样保留；
 * - 层序变化（重排/删层/复制/增层）或波长网格变化 → orderToken/网格不符，
 *   必须整树重建，旧树的矩阵不得用于新层序确认（“旧矩阵晚到”由 token 与 generation 拦截）。
 *
 * 工作量记录：逐波长保存初次准备（构建）与每次改层的复矩阵乘法、复标量乘法计数，
 * 以及复用/重建节点数，供 UI 与导出展示“准备/更新代价”。
 */
import { identityMatrix, matMul, type CMatrix } from './complex';
import type { FilmStack } from './model';
import { layerMatrix, type LayerPhase } from './solver';

/** 一次改层在单个波长上的工作量 */
export interface LayerUpdateWork {
  layerId: string;
  position: number;
  /** 改后所属代际；初次准备为 0，每改一层 +1 */
  generation: number;
  matrixMuls: number;
  scalarMuls: number;
  /** 原样复用（未重算）的树节点数 */
  reusedNodes: number;
  /** 本次重算的节点数（叶 + 祖先） */
  rebuiltNodes: number;
}

/** 单个波长的工作量台账 */
export interface WavelengthTreeWork {
  wavelength: number;
  prepareMatrixMuls: number;
  prepareScalarMuls: number;
  updates: LayerUpdateWork[];
}

interface TreeNode {
  lo: number;
  hi: number;
  product: CMatrix;
  left: TreeNode | null;
  right: TreeNode | null;
  leafLayerId: string | null;
}

interface SingleTree {
  root: TreeNode;
  /** 叶节点按层序索引，便于 O(1) 定位修改层 */
  leaves: TreeNode[];
  nodeCount: number;
  phases: LayerPhase[];
}

function buildNode(
  lo: number,
  hi: number,
  leafProducts: CMatrix[],
  layerIds: string[],
): { node: TreeNode; nodeCount: number; matrixMuls: number } {
  if (hi - lo === 1) {
    return {
      node: { lo, hi, product: leafProducts[lo], left: null, right: null, leafLayerId: layerIds[lo] },
      nodeCount: 1,
      matrixMuls: 0,
    };
  }
  const mid = lo + Math.floor((hi - lo) / 2);
  const l = buildNode(lo, mid, leafProducts, layerIds);
  const r = buildNode(mid, hi, leafProducts, layerIds);
  // 左段 · 右段：保持光传播顺序，不可交换
  const node: TreeNode = {
    lo,
    hi,
    product: matMul(l.node.product, r.node.product),
    left: l.node,
    right: r.node,
    leafLayerId: null,
  };
  return {
    node,
    nodeCount: l.nodeCount + r.nodeCount + 1,
    matrixMuls: l.matrixMuls + r.matrixMuls + 1,
  };
}

/**
 * 沿被改叶节点的祖先路径自底向上重算：只进入包含 leafPos 的那个子段，
 * 另一子段原样复用，每层仅 1 次矩阵乘法。绝不遍历无关分支。
 */
function rebuildPath(node: TreeNode, leafPos: number): { matrixMuls: number; rebuiltInternal: number } {
  if (!node.left || !node.right) {
    // 叶节点已由调用方重建，此处不再计矩阵乘法
    return { matrixMuls: 0, rebuiltInternal: 0 };
  }
  const goLeft = leafPos < node.left.hi;
  const child = goLeft ? node.left : node.right;
  const sub = rebuildPath(child, leafPos);
  node.product = matMul(node.left.product, node.right.product);
  return {
    matrixMuls: sub.matrixMuls + 1,
    rebuiltInternal: sub.rebuiltInternal + 1,
  };
}

/**
 * 有序积树林：固定波长集合与层序后构建；
 * 同序改层走 updateLayer，换序/换网格请重新 new 一片林。
 */
export class ProductTreeForest {
  readonly orderToken: string[];
  readonly wavelengths: number[];
  private readonly trees = new Map<number, SingleTree>();
  private readonly work = new Map<number, WavelengthTreeWork>();
  private readonly stackSnapshot: FilmStack;
  private generation = 0;

  constructor(stack: FilmStack, wavelengths: number[]) {
    this.orderToken = stack.layers.map((l) => l.id);
    this.wavelengths = [...wavelengths];
    this.stackSnapshot = structuredClone(stack);
    for (const wl of this.wavelengths) {
      const { tree, matrixMuls } = this.buildTree(stack, wl);
      this.trees.set(wl, tree);
      this.work.set(wl, {
        wavelength: wl,
        prepareMatrixMuls: matrixMuls,
        prepareScalarMuls: matrixMuls * 8,
        updates: [],
      });
    }
  }

  private buildTree(
    stack: FilmStack,
    wavelength: number,
  ): { tree: SingleTree; matrixMuls: number } {
    const layerIds = stack.layers.map((l) => l.id);
    const phases: LayerPhase[] = stack.layers.map((l, index) => ({
      layerId: l.id,
      index,
      label: l.label,
      n: l.n,
      d: l.d,
      delta: (2 * Math.PI * l.n * l.d) / wavelength,
      matrix: layerMatrix(l.n, l.d, wavelength),
    }));
    if (layerIds.length === 0) {
      const root: TreeNode = {
        lo: 0,
        hi: 0,
        product: identityMatrix(),
        left: null,
        right: null,
        leafLayerId: null,
      };
      return { tree: { root, leaves: [], nodeCount: 1, phases }, matrixMuls: 0 };
    }
    const leafProducts = phases.map((p) => p.matrix);
    const built = buildNode(0, layerIds.length, leafProducts, layerIds);
    return {
      tree: { root: built.node, leaves: this.collectLeaves(built.node), nodeCount: built.nodeCount, phases },
      matrixMuls: built.matrixMuls,
    };
  }

  private collectLeaves(root: TreeNode): TreeNode[] {
    const out: TreeNode[] = [];
    const walk = (n: TreeNode) => {
      if (!n.left && !n.right) out.push(n);
      else {
        if (n.left) walk(n.left);
        if (n.right) walk(n.right);
      }
    };
    walk(root);
    return out;
  }

  currentGeneration(): number {
    return this.generation;
  }

  /** 当前层序 token；外部确认谱前必须与膜系实际层序逐一比对 */
  currentOrderToken(): string[] {
    return [...this.orderToken];
  }

  totalNodesPerTree(): number {
    const any = this.trees.get(this.wavelengths[0]);
    return any?.nodeCount ?? 0;
  }

  totalMatrix(wavelength: number): CMatrix {
    const tree = this.trees.get(wavelength);
    if (!tree) throw new Error(`波长 ${wavelength} 不在积树林网格内`);
    return tree.root.product;
  }

  phasesOf(wavelength: number): LayerPhase[] {
    const tree = this.trees.get(wavelength);
    if (!tree) throw new Error(`波长 ${wavelength} 不在积树林网格内`);
    return tree.phases.map((p) => ({ ...p, matrix: p.matrix }));
  }

  /**
   * 同序改层：仅当 layerId 仍处于原位置时允许；否则拒绝（层序已变，需重建新林）。
   * 逐波长只重建该叶与祖先，其余节点复用，并逐波长记录工作量。
   */
  updateLayer(layerId: string, n: number, d: number): void {
    const position = this.orderToken.indexOf(layerId);
    if (position < 0) {
      throw new Error(`层 ${layerId} 不在当前层序中，旧积树不得用于新层序，须重建积树`);
    }
    const snapshotLayer = this.stackSnapshot.layers[position];
    if (snapshotLayer.id !== layerId) {
      throw new Error('层序 token 与快照不一致，拒绝以旧矩阵确认新层序');
    }
    snapshotLayer.n = n;
    snapshotLayer.d = d;
    this.generation += 1;

    for (const wl of this.wavelengths) {
      const tree = this.trees.get(wl)!;
      const leaf = tree.leaves[position];
      const phase = tree.phases[position];
      // 重建叶（三角函数重建，不计矩阵乘法）
      const newMatrix = layerMatrix(n, d, wl);
      leaf.product = newMatrix;
      phase.n = n;
      phase.d = d;
      phase.delta = (2 * Math.PI * n * d) / wl;
      phase.matrix = newMatrix;

      const before = this.work.get(wl)!;
      const { matrixMuls, rebuiltInternal } = rebuildPath(tree.root, position);
      const update: LayerUpdateWork = {
        layerId,
        position,
        generation: this.generation,
        matrixMuls,
        scalarMuls: matrixMuls * 8,
        // 叶节点本身重算 1 个 + 路径上的内部节点；其余节点全部原样复用
        reusedNodes: tree.nodeCount - (rebuiltInternal + 1),
        rebuiltNodes: rebuiltInternal + 1,
      };
      this.work.set(wl, { ...before, updates: [...before.updates, update] });
    }
  }

  /** 断言某膜系与本林同层序（token 逐一相等）；确认谱前调用，拦截陈旧结果 */
  assertSameOrder(stack: FilmStack): void {
    const token = stack.layers.map((l) => l.id);
    if (token.length !== this.orderToken.length || token.some((id, i) => id !== this.orderToken[i])) {
      throw new Error('膜系层序已变化，积树结果对新层序无效');
    }
  }

  /** 逐波长工作量台账（初次准备 + 历次改层） */
  workLedger(): WavelengthTreeWork[] {
    return this.wavelengths.map((wl) => structuredClone(this.work.get(wl)!));
  }

  /** 保留状态摘要：构建量与当前驻留节点规模 */
  retainedState(): {
    wavelengths: number;
    nodesPerTree: number;
    totalRetainedNodes: number;
    generation: number;
    orderToken: string[];
  } {
    const nodesPerTree = this.totalNodesPerTree();
    return {
      wavelengths: this.wavelengths.length,
      nodesPerTree,
      totalRetainedNodes: nodesPerTree * this.wavelengths.length,
      generation: this.generation,
      orderToken: [...this.orderToken],
    };
  }
}
