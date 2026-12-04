import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';
import { BehaviorSubject, catchError, map, of, switchMap, timer } from 'rxjs';
import { ApiService } from '@app/services/api.service';
import { StateService } from '@app/services/state.service';
import { PosCheckpoint, PosHealthRange } from '@interfaces/verge.interface';
import { VergeMiningComponent } from '../verge-mining/verge-mining.component';
import { healthCharts } from './verge-health-charts';

@Component({
  selector: 'app-verge-pos-health',
  standalone: true,
  imports: [CommonModule, RouterLink, NgxEchartsDirective, VergeMiningComponent],
  providers: [provideEchartsCore({ echarts: () => import('@app/graphs/echarts').then(module => module.echarts) })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './verge-pos-health.component.html',
  styleUrls: ['./verge-pos-health.component.scss'],
})
export class VergePosHealthComponent {
  readonly ranges: PosHealthRange[] = ['1h', '24h', '7d'];
  readonly selected = new BehaviorSubject<PosHealthRange>('24h');
  readonly view$ = this.selected.pipe(switchMap(range => timer(0, 15000).pipe(
    switchMap(() => this.apiService.getVergePosHealth$(range).pipe(
      map(health => ({ health, charts: healthCharts(health.history) })),
      catchError(() => of(null)),
    )),
  )));

  readonly bondLabels = {
    total: 'Total bonded', eligible: 'Eligible', immature: 'Immature', awaiting_snapshot: 'Awaiting snapshot',
    awaiting_activation: 'Awaiting activation', eligibility_locked: 'Eligibility locked',
  };
  readonly utxoLabels = {
    total: 'Total UTXOs', legacy_other: 'Legacy and other', pq_payments: 'PQ payments', bonds: 'Bonds',
    unbonding_locked: 'Locked unbonding', unbonding_unlocked: 'Unlocked unbonding',
  };
  readonly indexLabels = {
    disabled: 'Index disabled on the backing node', catching_up: 'Index catching up or rebuilding',
    unsupported: 'Index status unsupported by the backing node', stale: 'Index snapshot differs from the sampled tip', unavailable: 'Index unavailable',
  };
  readonly flagLabels = {
    initial_sync: 'Node synchronizing', stale_tip: 'Chain tip is stale', missing_snapshot: 'Eligible snapshot missing',
    clock_behind_tip: 'Node clock is behind the chain tip', finality_delayed: 'Finality delayed',
    low_checkpoint_participation: 'Stored checkpoint support below quorum',
    utxo_index_unavailable: 'UTXO index unavailable',
  };

  constructor(private apiService: ApiService, public stateService: StateService) {}

  trackChart(_index: number, chart: { name: string }): string {
    return chart.name;
  }

  display(value: number | string | null | undefined, unit = ''): string {
    return value == null ? 'Unavailable' : `${value}${unit ? ' ' + unit : ''}`;
  }

  checkpoint(value: PosCheckpoint | null): string {
    if (!value) { return 'Unavailable'; }
    return value.finalPow ? `Final PoW block · ${value.height}` : `Epoch ${this.display(value.epoch)} · block ${value.height}`;
  }

  get miningRoute(): string[] {
    const network = this.stateService.network;
    return network && network !== this.stateService.env.ROOT_NETWORK ? ['/', network, 'mining'] : ['/mining'];
  }
}
