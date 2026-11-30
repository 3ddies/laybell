import { useLocalSearchParams } from 'expo-router';
import ConnectionsView from '../../components/ConnectionsView';

// Followers ⇄ Following live in one swipeable view (components/ConnectionsView);
// this route just opens it on the Followers tab.
export default function FollowersScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ConnectionsView userId={id} initialTab="followers" />;
}
