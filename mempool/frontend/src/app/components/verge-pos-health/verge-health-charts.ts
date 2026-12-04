import type { EChartsOption } from '@app/graphs/echarts';
import type { PosHistoryPoint, VergeMiningStatistics } from '@interfaces/verge.interface';

function lines(series: { name: string; data: [number, number | null][] }[], unit: string): EChartsOption {
  return {
    animation: false,
    grid: { top: series.length > 1 ? 48 : 18, left: 8, right: 12, bottom: 18, containLabel: true },
    xAxis: { type: 'time', axisLabel: { color: '#9ba8ba', hideOverlap: true } },
    yAxis: { type: 'value', name: unit, min: 0, axisLabel: { color: '#9ba8ba' }, splitLine: { lineStyle: { opacity: 0.18 } } },
    legend: { show: series.length > 1, type: 'scroll', textStyle: { color: '#9ba8ba' } },
    tooltip: { trigger: 'axis', confine: true },
    series: series.map(item => ({ ...item, type: 'line', showSymbol: true, symbolSize: 4, connectNulls: false })),
  };
}

export function miningHistoryChart(stats: VergeMiningStatistics): EChartsOption {
  return lines(stats.algorithms.map((algorithm, index) => ({
    name: algorithm.algorithm,
    data: stats.history.map(point => [point.time, point.rates[index]]),
  })), 'H/s');
}

type HistoryMetric = Exclude<keyof PosHistoryPoint, 'time'>;
const metrics: { name: string; unit: string; fields: [string, HistoryMetric][] }[] = [
  { name: 'Last observed block interval', unit: 's', fields: [['Interval', 'interval']] },
  { name: 'Slot occupancy and checkpoint participation', unit: '%', fields: [['Occupancy', 'occupancy'], ['Stored support', 'participation']] },
  { name: 'Tip age', unit: 's', fields: [['Age', 'tipAge']] },
  { name: 'Finality lag', unit: 'epochs', fields: [['Lag', 'finalityLag']] },
  { name: 'Bond counts', unit: 'bonds', fields: [['Total', 'bondCount'], ['Eligible', 'eligibleCount']] },
];

export function healthCharts(points: PosHistoryPoint[]) {
  return metrics.map(metric => ({
    name: metric.name,
    options: metric.fields.some(([, key]) => points.some(point => point[key] !== null))
      ? lines(metric.fields.map(([name, key]) => ({ name, data: points.map((point): [number, number | null] => [point.time, point[key]]) })), metric.unit)
      : null,
  }));
}
