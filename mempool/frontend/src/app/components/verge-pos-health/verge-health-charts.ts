import type { EChartsOption } from '@app/graphs/echarts';
import type { PosHistoryPoint, VergeMiningStatistics } from '@interfaces/verge.interface';

const neon = ['#47e8ff', '#ce8aff', '#70f6ac', '#ffbf6b', '#ff86b8'];

function lines(series: { name: string; data: [number, number | null][] }[], unit: string): EChartsOption {
  const hasZoom = series.some(item => item.data.length >= 8);
  return {
    animation: false,
    color: neon,
    grid: { top: series.length > 1 ? 52 : 30, left: 10, right: 18, bottom: hasZoom ? 56 : 20, containLabel: true },
    xAxis: {
      type: 'time',
      axisLabel: { color: '#aebed3', hideOverlap: true, margin: 12 },
      axisLine: { lineStyle: { color: '#425573' } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value', name: unit, min: 0, max: unit === '%' ? 100 : undefined, splitNumber: 5,
      minInterval: unit === 'bonds' || unit === 'epochs' ? 1 : undefined,
      nameTextStyle: { color: '#c0cee1' },
      axisLabel: { color: '#aebed3', formatter: unit === '%' ? '{value}%' : '{value}' },
      splitLine: { lineStyle: { color: 'rgba(146, 174, 210, .19)', type: 'dashed' } },
    },
    legend: { show: series.length > 1, type: 'scroll', left: 'center', top: 5, textStyle: { color: '#c0cee1' } },
    tooltip: {
      trigger: 'axis', confine: true, backgroundColor: '#111e34', borderColor: '#547493',
      textStyle: { color: '#ebf6ff', fontSize: 12 },
      axisPointer: { type: 'line', lineStyle: { color: '#8cadcc', type: 'dashed' } },
      valueFormatter: (value: unknown) => typeof value === 'number'
        ? `${value.toLocaleString(undefined, { maximumFractionDigits: 4 })}${unit === '%' ? '%' : ' ' + unit}` : 'Unavailable',
    },
    dataZoom: hasZoom ? [{
      type: 'slider', filterMode: 'none', height: 20, bottom: 8, showDetail: true,
      borderColor: '#425573', backgroundColor: '#111e34', fillerColor: 'rgba(71, 232, 255, .15)',
      handleStyle: { color: '#47e8ff', borderColor: '#9df1ff' },
      textStyle: { color: '#aebed3' },
    }] : [],
    series: series.map((item, i) => {
      const color = neon[i % neon.length];
      return {
        ...item, type: 'line', showSymbol: item.data.length <= 24, symbolSize: 6, connectNulls: false,
        lineStyle: { color, width: 2.5, shadowColor: color, shadowBlur: 11 },
        itemStyle: { color, shadowColor: color, shadowBlur: 7 },
        emphasis: { focus: 'series', lineStyle: { width: 3.5, shadowBlur: 15 } },
        areaStyle: series.length === 1 ? {
          color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [
            { offset: 0, color: 'rgba(71, 232, 255, .18)' }, { offset: 1, color: 'rgba(71, 232, 255, .015)' },
          ] },
        } : undefined,
      };
    }),
  };
}

export function miningHistoryChart(stats: VergeMiningStatistics): EChartsOption {
  return lines(stats.algorithms.map((algorithm, index) => ({
    name: algorithm.algorithm,
    data: stats.history.map(point => [point.time, point.rates[index]]),
  })), 'H/s');
}

type HistoryMetric = Exclude<keyof PosHistoryPoint, 'time'>;
const metrics: { name: string; description: string; unit: string; fields: [string, HistoryMetric][] }[] = [
  { name: 'Last observed block interval', description: 'Seconds between the latest block and its parent at each observation.', unit: 's', fields: [['Interval', 'interval']] },
  { name: 'Slot occupancy and checkpoint participation', description: 'Filled elapsed slots and stored support for the best checkpoint link.', unit: '%', fields: [['Occupancy', 'occupancy'], ['Stored support', 'participation']] },
  { name: 'Tip age', description: 'Seconds since the latest block, as observed by the backing node.', unit: 's', fields: [['Age', 'tipAge']] },
  { name: 'Finality lag', description: 'Epochs between the node clock and the finalized checkpoint.', unit: 'epochs', fields: [['Lag', 'finalityLag']] },
  { name: 'Bond counts', description: 'Total confirmed bonds and the eligible subset.', unit: 'bonds', fields: [['Total', 'bondCount'], ['Eligible', 'eligibleCount']] },
];

export function healthCharts(points: PosHistoryPoint[]) {
  return metrics.map(metric => ({
    name: metric.name, description: metric.description,
    options: metric.fields.some(([, key]) => points.some(point => point[key] !== null))
      ? lines(metric.fields.map(([name, key]) => ({ name, data: points.map((point): [number, number | null] => [point.time, point[key]]) })), metric.unit)
      : null,
  }));
}
