// Gráfico do dashboard — monocromático, cor só no dia atual.
// Lazy: recharts não entra no bundle da loja.
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip as ReTooltip, Cell, CartesianGrid } from 'recharts';

export default function DashboardChart({ data = [], interval, highlightKey }) {
  return (
    <div className="h-[168px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.05)" />
          <XAxis dataKey="label" interval={interval}
            tick={{ fontSize: 11, fill: '#71717A' }} axisLine={false} tickLine={false} dy={4} />
          <YAxis width={58} tick={{ fontSize: 11, fill: '#71717A' }} axisLine={false} tickLine={false}
            tickFormatter={(v) => (v >= 1000 ? `R$${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}k` : `R$${v}`)} />
          <ReTooltip
            cursor={{ fill: 'rgba(255,255,255,0.03)' }}
            contentStyle={{ background: '#16161A', border: '1px solid rgba(255,255,255,0.10)', borderRadius: 8, fontSize: 12 }}
            labelStyle={{ color: '#A1A1AA' }}
            formatter={(v, n, { payload }) => [
              `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2 })} · ${payload.pedidos} pedido(s)`, 'Vendas',
            ]}
          />
          <Bar dataKey="valor" radius={[3, 3, 0, 0]} maxBarSize={36}>
            {data.map((e, i) => (
              <Cell key={i} fill={e.key === highlightKey ? '#34D399' : e.valor > 0 ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.06)'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
