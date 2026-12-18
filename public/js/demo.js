export function sample(platform) {
  const profile = { name: '星野遥', id: 'sample', warnings: [], complete: true }
  if (platform === 'steam') {
    const names = [
      '星露谷物语',
      '艾尔登法环',
      'Terraria',
      'Hades',
      '文明 VI',
      '空洞骑士',
      '潜水员戴夫',
      'Balatro',
      'Celeste',
      '双人成行',
      '传送门 2',
      '胡闹厨房 2',
    ]
    const times = [378, 246, 193, 112, 97, 88, 64, 58, 44, 38, 20, 12]
    const games = Array.from({ length: 128 }, (_, i) => ({
      id: i + 1,
      title: names[i] || `示例游戏 ${i + 1}`,
      minutes: i < 12 ? times[i] * 60 : i < 93 ? Math.round(648 / (i - 10)) : 0,
      recent: [584, 105, 0, 232, 0, 45][i] || 0,
      genres: [['模拟', '休闲'], ['角色扮演', '动作'], ['冒险', '独立'], ['动作', '独立'], ['策略']][
        i % 5
      ],
    }))
    return { ...profile, games, recent: games.filter((x) => x.recent) }
  }
  const titles = [
    '星际漫游',
    '雨后的海岸',
    '夏日便利店',
    '云端邮局',
    '明日轨道',
    '冬日的信',
    '晴空物语',
    '深海电台',
    '第七乐章',
    '追光少年',
    '向日葵列车',
    '猫与月台',
  ]
  const items = Array.from({ length: 164 }, (_, i) => ({
    id: String(i + 1),
    title: titles[i] || `示例动画 ${i + 1}`,
    rate: i < 121 ? [9, 8, 6, 10, 7, 9, 8, 5, 7, 8, 0, 7, 6][i % 13] : 0,
    type: i < 121 ? 2 : i < 140 ? 1 : i < 153 ? 3 : i < 159 ? 4 : 5,
    year: String(2008 + ((i * 7) % 17)),
    score: 5.9 + (i % 28) / 10,
    tags: [
      ['日常', '治愈'],
      ['青春', '校园'],
      ['科幻', '原创'],
      ['冒险', '奇幻'],
      ['音乐', '青春'],
      ['日常', '原创'],
    ][i % 6],
  }))
  return { ...profile, items, total: items.length }
}
