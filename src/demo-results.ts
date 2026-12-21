// Captured with the 0.17 CPU pipeline on the checked dist-demo fixtures.
// Enhanced OCR and SigLIP timestamps in seconds. Preserve unmatched frames.
export const measured: Record<
  string,
  {
    text: [startSeconds: number, text: string, endSeconds: number, confidence: number][]
    labels: [number, string[]][]
    related: [string, boolean][]
  }
> = {
  s0: { text: [[0, '江之电经过海边', 0, 0.99694]], labels: [[0, []]], related: [['0-small', false]] },
  's0-small': { text: [], labels: [[0, ['火车', '公路', '街道']]], related: [['0', false]] },
  s1: { text: [], labels: [[0, ['饮品', '咖啡']]], related: [['1-small', false]] },
  's1-small': { text: [], labels: [[0, ['饮品', '咖啡']]], related: [['1', false]] },
  s10: { text: [], labels: [[0, ['露营']]], related: [['10-copy', true]] },
  's10-copy': { text: [], labels: [[0, ['露营']]], related: [['10', true]] },
  s11: {
    text: [
      [0, '湖畔的小船', 2, 0.99879],
      [4, '林中徒步', 6, 0.99667],
      [8, '多洛米蒂群峰', 10, 0.99468],
      [12, '星空下的营地', 14, 0.99889],
    ],
    labels: [
      [0, []],
      [5, ['徒步']],
      [10, ['山峰']],
      [15, ['露营', '篝火', '夜景']],
    ],
    related: [],
  },
  s12: { text: [], labels: [[0, ['徒步']]], related: [] },
  s13: { text: [], labels: [[0, ['草地', '花卉', '山峰']]], related: [] },
  s14: { text: [], labels: [[0, ['公路']]], related: [] },
  s15: { text: [], labels: [[0, ['牛']]], related: [] },
  s16: {
    text: [
      [0, '日照金山', 2, 0.99856],
      [4, '盘山公路', 6, 0.99929],
      [8, '帐篷里的清晨', 10, 0.97711],
      [12, '草地上的雏菊', 14, 0.93839],
    ],
    labels: [
      [0, ['山峰']],
      [5, ['公路']],
      [10, ['露营']],
      [15, []],
    ],
    related: [],
  },
  s17: { text: [], labels: [[0, ['露营', '篝火']]], related: [] },
  s2: {
    text: [
      [0, '七里滨的浪', 2, 0.9919],
      [4, '江之岛的海风', 6, 0.99725],
      [8, '江之电经过海边', 10, 0.99694],
      [12, '落日下的渔船', 14, 0.99603],
    ],
    labels: [
      [0, ['海边']],
      [5, []],
      [10, []],
      [15, ['日落']],
    ],
    related: [],
  },
  s3: { text: [], labels: [[0, ['花卉']]], related: [] },
  s4: { text: [], labels: [[0, []]], related: [] },
  s5: {
    text: [
      [0, '街角的红色邮筒', 2, 0.99488],
      [4, '初夏的绣球花', 6, 0.99454],
      [8, '偶遇小柴犬', 10, 0.99817],
      [12, '午后的冰拿铁', 14, 0.99389],
    ],
    labels: [
      [0, ['街道']],
      [5, []],
      [10, ['狗']],
      [15, []],
    ],
    related: [],
  },
  s6: { text: [], labels: [[0, ['狗']]], related: [['6-copy', true]] },
  's6-copy': { text: [], labels: [[0, ['狗']]], related: [['6', true]] },
  s7: { text: [], labels: [[0, ['日落']]], related: [] },
  s8: { text: [], labels: [[0, ['食物']]], related: [] },
  s9: { text: [], labels: [[0, ['山峰']]], related: [] },
}
