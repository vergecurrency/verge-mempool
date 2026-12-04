import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { auditTime, catchError, defer, merge, of, map, shareReplay, switchMap, timer } from 'rxjs';
import { ApiService } from '@app/services/api.service';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';
import { miningHistoryChart } from '../verge-pos-health/verge-health-charts';
import { StateService } from '@app/services/state.service';

@Component({
  selector: 'app-verge-mining',
  standalone: true,
  imports: [CommonModule, NgxEchartsDirective],
  providers: [provideEchartsCore({ echarts: () => import('@app/graphs/echarts').then(module => module.echarts) })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './verge-mining.component.html',
})
export class VergeMiningComponent {
  @Input() historical = true;

  readonly statistics$ = defer(() => this.historical ? timer(0, 300000) : merge(this.stateService.blocks$, timer(0, 30000))).pipe(
    auditTime(200),
    switchMap(() => this.apiService.getVergeMiningStatistics$(this.historical).pipe(catchError(() => of(null)))),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  readonly chart$ = this.statistics$.pipe(map(stats => stats?.history?.length ? miningHistoryChart(stats) : null));

  constructor(private apiService: ApiService, private stateService: StateService) {}
}
