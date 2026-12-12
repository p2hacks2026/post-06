const REPLY_TYPES = [
  { max: 9, name: "圏外", comment: "もう一言あるだけで、会話の続きが見えてくる。" },
  { max: 19, name: "既読で完結", comment: "返事は届いた。次は相手が返したくなる一言を。" },
  { max: 29, name: "友達枠のエース", comment: "話しやすさはある。特別感はこれから。" },
  { max: 39, name: "いい人止まり", comment: "優しさに、あなたらしい一言を添えたい。" },
  { max: 49, name: "気になる伏兵", comment: "さりげない一言が、相手の印象に残りそう。" },
  { max: 59, name: "さりげなメロ", comment: "頑張りすぎない言葉選びに、魅力がある。" },
  { max: 69, name: "不意打ちの天才", comment: "自然な流れで、不意に心をつかむ返信。" },
  { max: 79, name: "沼への入口", comment: "もう少し話していたくなる、引力のある返信。" },
  { max: 89, name: "無自覚キラー", comment: "さらっと送った一言が、読み返したくなる言葉に。" },
  { max: 100, name: "メロの主犯", comment: "自然さも特別感も備えた、印象に残る返信。" },
];

export function diagnoseReply(total) {
  if (!Number.isInteger(total) || total < 0 || total > 100) return undefined;
  const { name, comment } = REPLY_TYPES.find(({ max }) => total <= max);
  return { name, comment };
}
